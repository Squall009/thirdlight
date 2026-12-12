# U4 design: player-chosen servers (fix batch 3)

The owner's ask (register 2026-12-12): a game may let its players type any server address, as the revived TOP game
does today ("people that can host their own at any url"). No allowlist the owner keeps. The engine checks the
address's form and names a refusal. This page is the lead's default design; the independent reviewer checks it
before a line is built, and its verdict is recorded at the end.

## Today

- `content.netEndpoints`: `{ id, url (wss://), playUrl? (ws:// only to localhost/private) }`
  (`project-model/src/net-endpoints.ts`, `netUrlProblem`: no userinfo, query or fragment; no spaces, quotes,
  commas, semicolons, backslashes; at most 512 characters).
- Scripts open by id only (`ctx.net.open('game')`, `runtime/src/net.ts`); compiled scripts' output scan refuses URLs
  and socket constructors, so an address never sits in script code.
- Play's page CSP `connect-src 'self' blob:` plus each declared Play address exactly (`backend/src/static-routes.ts`
  `previewCsp`, addresses from `backend/src/net-sources.ts` / `play-routes.ts`).
- An export writes `network.json` (id → address) beside `index.html`; the page reads it at start and refuses any
  address that is not `wss://` (`exporter/src/export-bootstrap.ts`). An export sets no CSP of its own (the host
  serving it decides).

## Proposed

1. **Schema.** `NetEndpoint` gains `address?: 'player'` (absent: fixed, as today). A player endpoint's `url` and
   `playUrl` become optional and mean a default the game may show; validation of present values is unchanged.
   Canonicalizer rebuilds the new field. Add-only (no version step needed beyond the field; the reviewer says if the
   project format needs one).
2. **Script API.** `ctx.net.open(id, options?: { url?: string })`. For a player endpoint `url` is the address
   (absent: the endpoint's default, else a refusal). For a fixed endpoint a `url` is refused ("endpoint '<id>' has a
   fixed address"). The address string comes from game data at run time (a UI field), never a literal in code: the
   output scan stays as it is.
3. **Check (one function, project-model, used by Play's host and the export's).** `netPlayerUrlProblem(url, inPlay)`
   = `netUrlProblem(url, local = inPlay)`: `wss://` only; `ws://` only in Play and only to localhost/private hosts;
   userinfo, query, fragment refused; length and character rules as today. A refusal arrives as the connection's
   `error` event then `close`, with the reason text (e.g. "address refused: a wss:// address"), and in Play's
   diagnostics.
4. **Play's policy.** A project that declares at least one player endpoint gets `wss:` in `connect-src` (scheme
   source) plus `ws://localhost:*` and `ws://127.0.0.1:*`; a project with none keeps exact URLs. Plain `ws://` to a
   private LAN address in Play is then blocked by the CSP even though the engine's check allows it: accepted, or
   add `ws:` to Play only (the engine's own check still refuses public `ws://`).
5. **Export.** `network.json` holds a player endpoint as its default address or `null`. The export page has no CSP;
   the engine's check is the guard (`wss://` only). The manual tells a host that serves the export with its own CSP
   to allow `wss:` when the game lets players type a server.
6. **Editor.** The endpoint row gets a "player chooses" toggle (url fields then read "default").
7. **Tests.** The check (counts of accepted/refused forms: wss ok; ws public refused; ws private in Play ok / in
   export refused; userinfo, query, fragment, bad characters refused), the CSP built for a project with and without
   a player endpoint, `open` with url on fixed vs player endpoints over the real host port, the export's
   `network.json` for a player endpoint, schema round trip.

## Questions for the reviewer

- Is a `wss:` scheme source the right policy, versus a typed list of hosts (which would make it an allowlist the
  owner keeps, which he does not want)?
- Play and private `ws://`: add `ws:` in Play, or only localhost?
- Anything a player-typed address can reach that a declared one cannot that needs a further refusal (e.g. the page's
  own origin, `localhost` from an export, IP literals, ports)?
- Should the refusal reasons be finer (one per rule)?

## Reviewer's verdict

Independent reviewer (Fable), 2026-12-12: **approve-with-changes**; the builder follows these as written.

- Policy: `wss:` in Play exposes nothing new (any `wss://` host can already be declared; the scheme source covers
  sockets only; the socket constructor stays in `game-host/src/net-socket.ts`). No further host refusal: the preview
  origin is `'self'` already, the backend socket checks Origin + token, `ws://` to link-local is refused, `wss://`
  needs a certificate. IP literals and ports stay open. Typed private `ws://` in Play: loopback only (no `ws:` scheme
  source); a LAN server is declared as `playUrl`, still listed exactly.
1. Schema: `url?: string` + `address?: 'player'`; `url` required when `address` is absent; another `address` value is
   a `fieldValue` error; `address` in `ENDPOINT_FIELDS`, `canonicalNetEndpoints`, `descriptor-content.ts`. Add-only,
   no version step.
2. Check: `netPlayerUrlProblem(url, inPlay): { rule, text } | null`, rule `form | scheme | credentials | query`;
   `netUrlProblem` shares its body (no second copy). Typed `ws://` in Play only to `localhost` / `127.0.0.1`
   (`isLoopbackNetHost`); LAN, `::1`, `*.localhost` refused for typed addresses. The socket gets the normalized
   `URL.href`, never the raw string.
3. CSP: one backend function `playConnectSources(endpoints, netAddresses): string[]` for all three call sites in
   `preview-routes.ts` (two shell pages, the `/play-build/?content=` worker script): every exact address, plus exactly
   `wss: ws://localhost:* ws://127.0.0.1:*` when any endpoint is `address: 'player'`. Never `ws:`, `*`, `https:`.
4. Play page config: `window.__thirdlightNet = { addresses, player: [ids] }` (a player endpoint with no default is
   in `player`, not in `addresses`); `preview-m3.ts`, `game-page.ts`, `sim-worker.ts`.
5. Export `network.json`: `{ "endpoints": { id: url }, "player": [ids] }`, no nulls; `parseNetDeployFile` returns
   `player` (ids by `NET_ENDPOINT_ID_RE`).
6. Runtime: `NetPort.playerEndpoints: readonly string[]`; open request `{ op: 'open', conn, endpoint, url? }`;
   `open(id, { url? })` returns null with a problem for a url on a fixed endpoint (`net_endpoint_fixed`), a
   non-string url, or a different url while that endpoint is connecting/open ("close it first"); same url returns
   the live connection.
7. Enforcement in `NetHost.connect` (`game-host/src/net-host.ts`), last before the transport: `NetHost` takes
   `{ addresses, player, inPlay }`; typed url on a non-player id, player id with no url and no default, or a failed
   check go through `fail()` (error, close 1006) with reason `address refused (<rule>): <text>` (missing: rule
   `none`), each within `NET_REASON_MAX_LENGTH` unclipped. `game-host` gets the `project-model` dependency in its own
   commit (boundary rule), no copy.
8. Replay: under `recordedTransport` the recorded frames carry the refusal; the host must not emit it twice.
9. Tests beyond the list above: CSP identical on shell and worker script; exact LAN `playUrl` and source addresses
   still listed beside a player endpoint; typed `ws://192.168.x.x` in Play refused (`scheme`); odd forms
   (`wss:example.com`) reach the transport normalized; `network.json` round trip with `player` incl. no default; second
   open with another url while live; replay of a refused open = one error + one close; every reason ≤ 123
   characters; canonicalizer keeps `address`; fixed endpoint without `url` still an error.
10. Manual: a host serving an export under its own CSP adds `connect-src wss:`; a typed LAN `ws://` does not work in
   Play: declare it as `playUrl`.
