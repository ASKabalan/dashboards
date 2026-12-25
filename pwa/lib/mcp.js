// Connectors: the MCP servers set in the app's Settings, which pages call through hub.use("mcp") (runtime/hub.js),
// as pages on claude.ai call its connectors. The app sends each call with the connector's headers (its token), so a
// page never sees them. Transport: Streamable HTTP of the MCP specification, version 2025-06-18
// (modelcontextprotocol.io/specification/2025-06-18/basic/transports). Each JSON-RPC message is POSTed to the
// server's address, and its response comes as one JSON body or in a stream of server-sent events. A server may give
// a session id at initialize, which every later request carries with the protocol version, and answers 404 once it
// has closed that session. A server without sessions gets neither header: Google's refuses both in a browser.
import {read, write} from "./store.js";

const PROTOCOL = "2025-06-18";
const WEEK = 7 * 24 * 3600 * 1000; // the longest a call's result is kept on the device, as on claude.ai
const sessions = new Map();         // connector name -> Promise of {id, version}: the session opened with initialize
let nextId = 1;

function connectorError(code, server, message, extra) {
  return Object.assign(new Error(message), {code, server, ...extra});
}

// One JSON-RPC message sent to a connector: {result, sessionId} of its response (result null for a notification).
async function sendToConnector(connector, session, message) {
  let response;
  try {
    response = await fetch(connector.url, {
      method: "POST", cache: "no-store", signal: AbortSignal.timeout(120000),
      headers: {...connector.headers, "Content-Type": "application/json", Accept: "application/json, text/event-stream",
                ...(session?.id ? {"Mcp-Session-Id": session.id, "MCP-Protocol-Version": session.version} : {})},
      body: JSON.stringify(message),
    });
  } catch (error) {
    throw connectorError("server_unavailable", connector.name, `${connector.name} cannot be reached (${error.message}). `
      + "The device may be offline, or the server may refuse calls from a browser.", {retryable: true});
  }
  if (response.status === 404 && session?.id) {
    throw connectorError("upstream_error", connector.name, `${connector.name} closed the session.`, {expired: true});
  }
  if (response.status === 401 || response.status === 403) {
    throw connectorError("needs_reauth", connector.name, `${connector.name} refused the token: connect it again in the app's Settings, under Connectors.`);
  }
  if (response.status === 429 || response.status >= 500) {
    throw connectorError("server_unavailable", connector.name, `${connector.name} answered ${response.status}.`, {retryable: true});
  }
  if (!response.ok) throw connectorError("upstream_error", connector.name, `${connector.name} answered ${response.status}.`);
  if (message.id === undefined) return {result: null, sessionId: null};
  let answer = null;
  try {
    if ((response.headers.get("Content-Type") ?? "").includes("text/event-stream")) {
      // events end with a blank line, and their data lines hold one JSON-RPC message; the response is the one with this id
      const reader = response.body.pipeThrough(new TextDecoderStream()).getReader();
      let buffer = "";
      while (!answer) {
        const {value, done} = await reader.read();
        if (done) break;
        buffer += value;
        for (let end = buffer.search(/\r?\n\r?\n/); end >= 0 && !answer; end = buffer.search(/\r?\n\r?\n/)) {
          const data = buffer.slice(0, end).split(/\r?\n/).filter((line) => line.startsWith("data:"))
            .map((line) => line.slice(5).replace(/^ /, "")).join("\n");
          buffer = buffer.slice(end).replace(/^\r?\n\r?\n/, "");
          const parsed = data ? JSON.parse(data) : null;
          if (parsed?.id === message.id) answer = parsed;
        }
      }
      reader.cancel().catch(() => {});
    } else {
      answer = await response.json();
    }
  } catch (error) {
    throw connectorError("upstream_error", connector.name, `${connector.name} sent a response that is not JSON-RPC (${error.message}).`);
  }
  if (!answer) throw connectorError("upstream_error", connector.name, `${connector.name} sent no response.`);
  if (answer.error) throw connectorError("upstream_error", connector.name, `${connector.name}: ${answer.error.message}`);
  return {result: answer.result, sessionId: response.headers.get("Mcp-Session-Id")};
}

// A request to a connector, in its session, which is opened at the first request (initialize, then the initialized
// notification) and opened again once when the server has closed it.
async function requestConnector(connector, method, params) {
  for (let attempt = 1; ; attempt += 1) {
    if (!sessions.has(connector.name)) {
      const opening = sendToConnector(connector, null, {jsonrpc: "2.0", id: nextId++, method: "initialize",
        params: {protocolVersion: PROTOCOL, capabilities: {}, clientInfo: {name: "dashboard-hub", version: "1"}}})
        .then(async ({result, sessionId}) => {
          const session = {id: sessionId, version: result?.protocolVersion ?? PROTOCOL};
          await sendToConnector(connector, session, {jsonrpc: "2.0", method: "notifications/initialized"});
          return session;
        });
      sessions.set(connector.name, opening);
      opening.catch(() => sessions.delete(connector.name));
    }
    const session = await sessions.get(connector.name);
    try {
      return (await sendToConnector(connector, session, {jsonrpc: "2.0", id: nextId++, method, params})).result;
    } catch (error) {
      if (!error.expired || attempt > 1) throw error;
      sessions.delete(connector.name);
    }
  }
}

// A connector signed in with OAuth (Google Calendar or Notion, app.js) as it is, or with a new access token when its
// own has expired or will within a minute. The refresh token gives the new one, which is kept with the connector.
async function renewSignIn(connector) {
  if (!connector.oauth?.refreshToken || connector.oauth.expiresAt > Date.now() + 60000) return connector;
  let response;
  try {
    response = await fetch(connector.oauth.tokenUrl, {method: "POST", cache: "no-store", body: new URLSearchParams({
      grant_type: "refresh_token", refresh_token: connector.oauth.refreshToken, client_id: connector.oauth.clientId,
      ...(connector.oauth.clientSecret ? {client_secret: connector.oauth.clientSecret} : {}),
      ...(connector.oauth.resource ? {resource: connector.oauth.resource} : {})})});
  } catch (error) {
    throw connectorError("server_unavailable", connector.name, `${connector.name} cannot renew its sign-in (${error.message}).`, {retryable: true});
  }
  const tokens = await response.json().catch(() => ({}));
  if (!response.ok) {
    throw connectorError("needs_reauth", connector.name, `${connector.name} refused to renew the sign-in `
      + `(${tokens.error_description ?? tokens.error ?? response.status}): sign in again in the app's Settings, under Connectors.`);
  }
  const renewed = {...connector, headers: {...connector.headers, Authorization: `Bearer ${tokens.access_token}`},
                   oauth: {...connector.oauth, refreshToken: tokens.refresh_token ?? connector.oauth.refreshToken,
                           expiresAt: Date.now() + tokens.expires_in * 1000}};
  await write("settings", "connectors", ((await read("settings", "connectors")) ?? [])
    .map((candidate) => candidate.name === connector.name ? renewed : candidate));
  return renewed;
}

// A call's identity: its JSON with the keys of every object in order, so that the order of an input's keys does not count.
function sortedJson(value) {
  if (Array.isArray(value)) return `[${value.map(sortedJson).join(",")}]`;
  if (value && typeof value === "object") {
    return `{${Object.keys(value).sort().map((key) => `${JSON.stringify(key)}:${sortedJson(value[key])}`).join(",")}}`;
  }
  return JSON.stringify(value) ?? "null";
}

// callTool of hub.use("mcp"): {content, structuredContent, payload}, with cache: {storedAt} when it comes from the
// device. A result is kept only when the page asks for it (cache: {staleTime, gcTime, refresh}), and served while it
// is younger than staleTime. payload is structuredContent, else the first text block parsed as JSON, else that text.
export async function callConnectorTool(slug, server, tool, input, cache) {
  const connector = ((await read("settings", "connectors")) ?? []).find((candidate) => candidate.name === server);
  if (!connector) {
    throw connectorError("server_not_connected", server, `${server} is not connected: add it in the app's Settings, under Connectors.`);
  }
  const gcTime = Math.min(cache?.gcTime ?? 300000, WEEK);
  const kept = Boolean(cache) && gcTime > 0;
  const key = `call:${slug}:${sortedJson([server, tool, input ?? null])}`;
  if (kept && !cache.refresh) {
    const stored = await read("state", key);
    const age = stored ? Date.now() - stored.storedAt : Infinity;
    if (age < Math.min(cache.staleTime ?? 0, gcTime)) return {...stored.result, cache: {storedAt: stored.storedAt, revalidating: false}};
  }
  const result = await requestConnector(await renewSignIn(connector), "tools/call", {name: tool, arguments: input ?? {}});
  const text = result?.content?.find((block) => block.type === "text")?.text;
  if (result?.isError) throw connectorError("tool_error", server, text ?? `${tool} reported a failure.`, {result});
  let payload = result?.structuredContent;
  if (payload === undefined && text !== undefined) {
    try {
      payload = JSON.parse(text);
    } catch {
      payload = text;
    }
  }
  const answer = {content: result?.content ?? [], structuredContent: result?.structuredContent, payload};
  if (kept) await write("state", key, {result: answer, storedAt: Date.now(), until: Date.now() + gcTime});
  return answer;
}

// listTools of hub.use("mcp"): {servers: [{server, authStatus, tools: [{name, description, annotations}]}]}, for
// every connector or the one named
export async function listConnectorTools(server) {
  const servers = [];
  for (const connector of (await read("settings", "connectors")) ?? []) {
    if (server !== undefined && connector.name !== server) continue;
    const tools = [];
    let authStatus = "connected";
    try {
      const signedIn = await renewSignIn(connector);
      let cursor;
      do {
        const listed = await requestConnector(signedIn, "tools/list", cursor ? {cursor} : {});
        for (const tool of listed?.tools ?? []) tools.push({name: tool.name, description: tool.description ?? "", annotations: tool.annotations});
        cursor = listed?.nextCursor;
      } while (cursor);
    } catch (error) {
      authStatus = error.code === "needs_reauth" ? "needs_reauth" : "unknown";
    }
    servers.push({server: connector.name, authStatus, tools});
  }
  return {servers};
}
