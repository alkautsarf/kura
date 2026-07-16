// Userscript injected into qutebrowser. Placeholders __KURA_HOST__,
// __KURA_PORT__, __KURA_SECRET__ are replaced by install.ts before write.

export const USERSCRIPT_TEMPLATE = `// ==UserScript==
// @name         kura
// @namespace    kura
// @version      0.1
// @description  inject window.ethereum routed to local kura daemon
// @match        *://*/*
// @run-at       document-start
// @grant        GM.xmlHttpRequest
// @grant        GM_xmlhttpRequest
// @connect      127.0.0.1
// ==/UserScript==

(function () {
  if (window.__kura_injected) return;
  window.__kura_injected = true;

  var HOST = "__KURA_HOST__";
  var PORT = __KURA_PORT__;
  var SECRET = "__KURA_SECRET__";
  var ORIGIN = location.origin;
  var BASE = "https://" + HOST + ":" + PORT;
  // Opaque origins (sandboxed iframes, data: URLs) all serialize location.origin
  // to the string "null". A grant can never be keyed by that, or every such frame
  // on every site would share one authorization, so this provider never claims a
  // grant from one. The daemon refuses these too; this is the fail-fast half.
  //
  // indexOf, not a regex: this file is a template literal, which eats the
  // backslashes in an escaped regex (/^https?:\\/\\// would emit as /^https?:///,
  // i.e. a regex followed by a line comment, silently assigning a truthy RegExp).
  var ORIGIN_OK = ORIGIN.indexOf("https://") === 0 || ORIGIN.indexOf("http://") === 0;

  var gm = (typeof GM !== "undefined" && GM.xmlHttpRequest) ? GM.xmlHttpRequest : (typeof GM_xmlhttpRequest !== "undefined" ? GM_xmlhttpRequest : null);

  // 3 attempts total with 200ms backoff. Only retry on transport failure
  // (status=0 = ECONNREFUSED / connection never reached daemon, e.g., briefly
  // mid brew-upgrade or launchctl-kickstart). Non-zero status means the daemon
  // received the request and responded; retrying would risk creating duplicate
  // /requests entries (two popups for one user click).
  function req(path, body, method) {
    var verb = method || (body ? "POST" : "GET");
    return new Promise(function (resolve, reject) {
      var attemptsLeft = 3;
      function attempt() {
        attemptsLeft -= 1;
        if (!gm) {
          fetch(BASE + path, {
            method: verb,
            headers: { "X-Kura-Key": SECRET, "Content-Type": "application/json" },
            body: body ? JSON.stringify(body) : undefined,
          }).then(function (r) { return r.json(); }).then(resolve, function (e) {
            if (attemptsLeft > 0) { setTimeout(attempt, 200); return; }
            reject(e);
          });
          return;
        }
        gm({
          method: verb,
          url: BASE + path,
          headers: { "X-Kura-Key": SECRET, "Content-Type": "application/json" },
          data: body ? JSON.stringify(body) : undefined,
          onload: function (r) {
            try { resolve(JSON.parse(r.responseText)); } catch (e) { reject(new Error("kura: bad json: " + (r.responseText||"").slice(0,80))); }
          },
          onerror: function (e) {
            var status = e && e.status;
            if (attemptsLeft > 0 && (!status || status === 0)) {
              console.warn("kura: transport failure (status=" + status + "), retrying in 200ms (" + attemptsLeft + " left)");
              setTimeout(attempt, 200);
              return;
            }
            var info = "kura GM.xhr error: status=" + status + " statusText=" + (e && e.statusText) + " readyState=" + (e && e.readyState);
            console.error(info, e);
            reject(new Error(info));
          },
          ontimeout: function () {
            if (attemptsLeft > 0) {
              console.warn("kura: GM.xhr timeout, retrying in 200ms (" + attemptsLeft + " left)");
              setTimeout(attempt, 200);
              return;
            }
            reject(new Error("kura GM.xhr timeout"));
          },
        });
      }
      attempt();
    });
  }

  var listeners = {};
  function emit(name, payload) {
    (listeners[name] || []).forEach(function (cb) {
      try { cb(payload); } catch (e) { console.error("kura listener error", e); }
    });
  }

  var currentChainId = "0x1";
  var currentAccounts = [];

  // Normalizes to a canonical 0x-hex string. parseInt accepts "2105" as readily
  // as "0x2105", so re-serializing keeps a sloppy dapp from parking a non-hex
  // value in eth_chainId's answer.
  function setChain(numeric) {
    var hex = "0x" + numeric.toString(16);
    currentChainId = hex;
    // Dapps read these sync properties directly instead of calling eth_chainId,
    // so they have to move with the internal state or they go stale.
    provider.chainId = hex;
    provider.networkVersion = String(numeric);
    return hex;
  }

  var connectEmitted = false;
  function markConnected() {
    // EIP-1193 connect means "the provider can serve RPC", not "accounts were
    // granted", and it fires at most once. Emitting it only on a restore would
    // make a dapp that gates its UI on connect work after a reload but hang on
    // the very first connect of a session.
    if (connectEmitted) return;
    connectEmitted = true;
    emit("connect", { chainId: currentChainId });
  }

  // Per-origin authorization lives in the daemon (~/.kura/state.json), not in
  // this page. A reload resets currentAccounts to [], and EIP-1193 requires
  // eth_accounts to keep returning the authorized account without prompting,
  // so we rehydrate from the daemon before answering anything.
  //
  // Lazily, not at injection: the userscript matches *://*/* and most pages
  // never touch a provider method. The first rpcRequest pays one local
  // roundtrip; a page that never touches the provider never hits the daemon.
  //
  // stateOwned latches once this page holds authoritative state, whether from a
  // restore or from the user acting (connect, revoke, switch). Without it, a
  // restore that failed at load could land arbitrarily later and overwrite the
  // chain or accounts the dapp had since established, flipping the network out
  // from under calldata the dapp already built.
  var stateOwned = false;
  var restorePromise = null;
  var restoreBlockedUntil = 0;
  var RESTORE_BACKOFF_MS = 3000;

  function ensureRestored() {
    if (stateOwned || !ORIGIN_OK) return Promise.resolve();
    if (restorePromise) return restorePromise;
    // Bounded backoff. Every rpcRequest awaits this, and req() burns 3 attempts
    // with 200ms backoff on transport failure, so a page loaded while the daemon
    // is down would otherwise pay ~600ms of dead retry per call before that call
    // fails on its own.
    if (Date.now() < restoreBlockedUntil) return Promise.resolve();
    restorePromise = req("/session?origin=" + encodeURIComponent(ORIGIN)).then(function (s) {
      restorePromise = null;
      // req() resolves for non-2xx as well (fetch doesn't reject on 4xx/5xx and
      // GM.xhr fires onload), so a 401/500 error body arrives here looking like
      // success. Only a well-formed session response is authoritative; latching
      // on an error body would cache "disconnected" for the tab's whole life.
      if (!s || !Array.isArray(s.accounts)) {
        restoreBlockedUntil = Date.now() + RESTORE_BACKOFF_MS;
        console.warn("kura: /session did not return a session, staying disconnected", s);
        return;
      }
      stateOwned = true;
      if (s.accounts.length > 0) {
        currentAccounts = s.accounts;
        if (s.chainId) setChain(s.chainId);
      }
      // Deliberately no accountsChanged: that signals a change the user made,
      // and MetaMask doesn't fire it on load either.
      markConnected();
    }, function (e) {
      // Daemon unreachable (mid brew-upgrade, not running). Degrade to an empty
      // provider rather than wedging the page, and retry after the backoff
      // instead of caching the failure forever.
      restorePromise = null;
      restoreBlockedUntil = Date.now() + RESTORE_BACKOFF_MS;
      console.warn("kura: session restore failed, provider starts disconnected", e);
    });
    return restorePromise;
  }

  // Records the chain against this origin's grant and reports what the daemon
  // knows. Resolves null when the daemon can't be reached, which callers treat
  // as "apply the switch anyway" rather than failing an otherwise-good switch.
  // { known:false } means kura cannot serve the chain at all; { persisted:false }
  // just means there is no grant yet to store it against, which is fine.
  function persistChain(chainId) {
    if (!ORIGIN_OK) return Promise.resolve(null);
    return req("/session/chain", { origin: ORIGIN, chainId: chainId }).then(
      function (r) { return r && typeof r.known === "boolean" ? r : null; },
      function (e) { console.warn("kura: chain persist failed", e); return null; },
    );
  }

  async function rpcRequest(args) {
    var method = args && args.method;
    var params = args && args.params || [];
    await ensureRestored();
    if (method === "eth_chainId") return currentChainId;
    if (method === "eth_accounts") return currentAccounts;
    if (method === "eth_requestAccounts") {
      if (!ORIGIN_OK) throw { code: 4100, message: "kura: cannot authorize an opaque origin" };
      // Already authorized on this origin: resolve without a popup. Matches
      // MetaMask, and stops an already-connected dapp from re-prompting on
      // every "Connect" click. wallet_requestPermissions below is the
      // explicit re-prompt path.
      //
      // Re-check with the daemon rather than trusting page memory: the grant can
      // be revoked from the TUI while this tab is open, and answering from
      // memory would make that revoke a no-op until the user happened to reload.
      if (currentAccounts.length > 0) {
        var live = await req("/session?origin=" + encodeURIComponent(ORIGIN))
          .catch(function () { return null; });
        // Only a well-formed answer is evidence. If the daemon is unreachable we
        // cannot prove the grant is gone, so keep what we have rather than
        // dropping a live connection over a hiccup.
        if (!live || !Array.isArray(live.accounts)) return currentAccounts;
        if (live.accounts.length > 0) {
          currentAccounts = live.accounts;
          return currentAccounts;
        }
        // Definitively revoked. Tell the dapp, then fall through to a fresh popup.
        currentAccounts = [];
        emit("accountsChanged", []);
      }
      var result = await req("/requests", {
        kind: "connect",
        chainId: parseInt(currentChainId, 16) || 1,
        source: "shim:" + ORIGIN,
        origin: ORIGIN,
        payload: { params: params },
      });
      if (result.decision === "approve" && Array.isArray(result.accounts)) {
        stateOwned = true;
        currentAccounts = result.accounts;
        emit("accountsChanged", currentAccounts);
        markConnected();
        return currentAccounts;
      }
      throw { code: 4001, message: result.error || "user rejected" };
    }
    if (method === "wallet_switchEthereumChain") {
      var target = params && params[0] && params[0].chainId;
      if (!target) throw { code: -32602, message: "invalid params" };
      var targetId = parseInt(target, 16);
      if (!targetId) throw { code: -32602, message: "invalid chainId: " + target };
      // Ask before applying. If kura can't serve the chain, EIP-3085 says answer
      // 4902 so the dapp offers wallet_addEthereumChain; applying anyway would
      // report success and then fail every later call with an opaque RPC error.
      var chainResp = await persistChain(targetId);
      if (chainResp && chainResp.known === false) {
        throw {
          code: 4902,
          message: "Unrecognized chain ID " + target + ". Add it to kura with \`kura chain add\`.",
        };
      }
      stateOwned = true;
      var applied = setChain(targetId);
      emit("chainChanged", applied);
      return null;
    }
    if (method === "wallet_addEthereumChain") {
      // We don't maintain a known-chain list dapp-side. The daemon's chain
      // list is authoritative; if the chain isn't supported the next eth_call
      // will surface that. Accept silently for now (matches MetaMask UX once
      // the chain is already added).
      var addedChain = params && params[0] && params[0].chainId;
      if (!addedChain) return null;
      var addedId = parseInt(addedChain, 16);
      if (!addedId) throw { code: -32602, message: "invalid chainId: " + addedChain };
      var addResp = await persistChain(addedId);
      if (addResp && addResp.known === false) {
        // kura's chain list is user-managed (chains.toml); a dapp cannot add to
        // it. Saying so beats silently accepting and failing every later call.
        throw {
          code: -32602,
          message: "kura: chain " + addedId + " is not configured. Add it with \`kura chain add\`.",
        };
      }
      stateOwned = true;
      var addApplied = setChain(addedId);
      emit("chainChanged", addApplied);
      return null;
    }
    if (method === "wallet_getCapabilities") {
      // EIP-5792: empty caps => "legacy wallet, no atomic batch / paymaster /
      // session keys". Without this, dapps that probe capabilities (Uniswap,
      // newer Aave) may bail before falling back to legacy eth_sendTransaction.
      var capAccount = (params && params[0]) || (currentAccounts[0] || "0x");
      var caps = {};
      caps[capAccount] = {};
      return caps;
    }
    if (method === "wallet_sendCalls") {
      // EIP-5792 atomic batch. We don't implement; dapps must fall back to
      // legacy eth_sendTransaction after seeing -32601.
      throw { code: -32601, message: "kura: wallet_sendCalls not implemented, use eth_sendTransaction" };
    }
    if (method === "wallet_getCallsStatus" || method === "wallet_showCallsStatus") {
      throw { code: -32601, message: "kura: " + method + " not implemented" };
    }
    if (method === "wallet_revokePermissions") {
      // Now that a grant outlives the page, a dapp-side disconnect has to drop
      // the stored record too, or the next reload would silently reconnect.
      // The TUI connections view [c] revokes the same record.
      //
      // Drop the stored grant FIRST and surface any failure. Clearing the page
      // and then swallowing a failed DELETE would render a disconnected UI over
      // a grant that is still live, and the next reload would restore it: the
      // exact silent reconnect this path exists to prevent.
      var revoked = await req(
        "/connections?origin=" + encodeURIComponent(ORIGIN) + "&via=dapp",
        null,
        "DELETE",
      );
      if (!revoked || revoked.ok !== true) {
        throw { code: -32603, message: "kura: revoke failed, the grant is still active" };
      }
      stateOwned = true;
      currentAccounts = [];
      emit("accountsChanged", []);
      return null;
    }
    if (method === "wallet_watchAsset") {
      // We don't track tokens client-side; portfolio is derived from on-chain.
      return false;
    }
    if (method === "wallet_requestPermissions") {
      // Dapps use this to ask for eth_accounts permission. Treat as connect.
      // Always prompts, even when a grant exists: this is the explicit re-prompt
      // path, and it's how a user re-points an origin at a different wallet.
      if (!ORIGIN_OK) throw { code: 4100, message: "kura: cannot authorize an opaque origin" };
      var permResult = await req("/requests", {
        kind: "connect",
        chainId: parseInt(currentChainId, 16) || 1,
        source: "shim:" + ORIGIN,
        origin: ORIGIN,
        payload: { params: params, method: method },
      });
      if (permResult.decision === "approve" && Array.isArray(permResult.accounts)) {
        stateOwned = true;
        currentAccounts = permResult.accounts;
        emit("accountsChanged", currentAccounts);
        markConnected();
        return [{ parentCapability: "eth_accounts", caveats: [{ type: "restrictReturnedAccounts", value: currentAccounts }] }];
      }
      throw { code: 4001, message: permResult.error || "user rejected" };
    }
    if (method === "wallet_getPermissions") {
      if (currentAccounts.length === 0) return [];
      return [{ parentCapability: "eth_accounts", caveats: [{ type: "restrictReturnedAccounts", value: currentAccounts }] }];
    }
    if (method === "personal_sign" || method === "eth_signTypedData_v4" || method === "eth_sign") {
      var sigResult = await req("/requests", {
        kind: method === "personal_sign" ? "personal_sign" : "eth_signTypedData_v4",
        chainId: parseInt(currentChainId, 16) || 1,
        source: "shim:" + ORIGIN,
        origin: ORIGIN,
        payload: { params: params },
      });
      if (sigResult.decision === "approve") return sigResult.signature || "0x";
      throw { code: 4001, message: "user rejected" };
    }
    if (method === "eth_sendTransaction") {
      var tx = (params && params[0]) || {};
      var txResult = await req("/requests", {
        kind: "eth_sendTransaction",
        chainId: parseInt(currentChainId, 16) || 1,
        source: "shim:" + ORIGIN,
        origin: ORIGIN,
        payload: tx,
      });
      if (txResult.decision === "approve" && txResult.txHash) return txResult.txHash;
      throw { code: 4001, message: txResult.error || "user rejected" };
    }
    if (method && (method.indexOf("eth_") === 0 || method.indexOf("net_") === 0 || method === "web3_clientVersion")) {
      var r;
      try {
        r = await req("/rpc?chain=" + (parseInt(currentChainId, 16) || 1), { method: method, params: params });
      } catch (e) {
        throw { code: -32603, message: "kura: rpc transport failed: " + (e && e.message || e) };
      }
      if (r && r.result !== undefined) return r.result;
      if (r && r.error) {
        var errCode = (r.error && r.error.code) || -32603;
        var errMsg = (r.error && r.error.message) || "kura rpc error";
        throw { code: errCode, message: errMsg };
      }
      throw { code: -32603, message: "kura rpc returned no result" };
    }
    throw { code: -32601, message: "method not supported by kura: " + method };
  }

  var provider = {
    isMetaMask: true,
    isKura: true,
    chainId: currentChainId,
    networkVersion: "1",
    request: rpcRequest,
    enable: function () { return rpcRequest({ method: "eth_requestAccounts" }); },
    sendAsync: function (args, cb) {
      rpcRequest(args).then(function (result) { cb(null, { id: args.id, jsonrpc: "2.0", result: result }); }, function (err) { cb(err); });
    },
    send: function (methodOrArgs, paramsOrCb) {
      if (typeof methodOrArgs === "string") {
        return rpcRequest({ method: methodOrArgs, params: paramsOrCb || [] });
      }
      return this.sendAsync(methodOrArgs, paramsOrCb);
    },
    on: function (event, cb) { (listeners[event] = listeners[event] || []).push(cb); return provider; },
    removeListener: function (event, cb) { listeners[event] = (listeners[event] || []).filter(function (x) { return x !== cb; }); return provider; },
    addListener: function (event, cb) { return provider.on(event, cb); },
    removeAllListeners: function (event) { if (event) delete listeners[event]; else for (var k in listeners) delete listeners[k]; return provider; },
  };

  if (!window.ethereum) {
    Object.defineProperty(window, "ethereum", { value: provider, writable: false, configurable: false });
  }

  var info = {
    uuid: "kura-" + Math.random().toString(36).slice(2),
    name: "kura",
    icon: "data:image/svg+xml;utf8,<svg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 64 64'><rect width='64' height='64' fill='%23000'/><text x='32' y='40' fill='%23fff' font-size='28' text-anchor='middle' font-family='monospace'>k</text></svg>",
    rdns: "xyz.kura.wallet",
  };
  function announce() {
    window.dispatchEvent(new CustomEvent("eip6963:announceProvider", {
      detail: Object.freeze({ info: info, provider: provider }),
    }));
  }
  window.addEventListener("eip6963:requestProvider", announce);
  announce();
})();
`;
