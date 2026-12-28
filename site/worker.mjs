export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    if (url.pathname === "/posthog.js") {
      const token = String(env.POSTHOG_PROJECT_TOKEN || "").trim();
      const configuredHost = String(env.POSTHOG_API_HOST || "").trim();
      let apiHost = "";
      try {
        const parsed = new URL(configuredHost);
        const hostParts = parsed.hostname.toLowerCase().split(".");
        const validPostHogHost = hostParts.length === 4 && hostParts[1] === "i" &&
          hostParts[2] === "posthog" && hostParts[3] === "com" && /^[a-z0-9-]+$/.test(hostParts[0]);
        if (parsed.protocol === "https:" && validPostHogHost &&
            parsed.pathname === "/" && !parsed.search && !parsed.hash) apiHost = parsed.origin;
      } catch {}
      if (!token || !apiHost) {
        const warning = url.hostname === "vek-games-dev.kasstra666.workers.dev"
          ? "console.error('VEK GAMES PostHog is disabled: POSTHOG_PROJECT_TOKEN or POSTHOG_API_HOST is missing.');"
          : "";
        return new Response(warning, { headers: {
          "content-type": "application/javascript; charset=utf-8",
          "cache-control": "no-store",
          "x-content-type-options": "nosniff"
        }});
      }
      const assetHost = apiHost.replace(".i.posthog.com", "-assets.i.posthog.com");
      const bootstrap = `!function(t,e){var o,n,p,r;e.__SV||(window.posthog&&window.posthog.__loaded)||(window.posthog=e,e._i=[],e.init=function(i,s,a){function g(t,e){var o=e.split(".");2==o.length&&(t=t[o[0]],e=o[1]),t[e]=function(){t.push([e].concat(Array.prototype.slice.call(arguments,0)))}}p||((p=t.createElement("script")).type="text/javascript",p.crossOrigin="anonymous",p.async=!0,p.src=${JSON.stringify(assetHost + "/static/array.js")},p.onerror=function(){p=null},(r=t.getElementsByTagName("script")[0]).parentNode.insertBefore(p,r));var u=e;for(void 0!==a?u=e[a]=[]:a="posthog",u.people=u.people||[],Object.defineProperty(u,"toString",{configurable:!0,enumerable:!0,writable:!0,value:function(t){var e="posthog";return"posthog"!==a&&(e+="."+a),t||(e+=" (stub)"),e}}),Object.defineProperty(u.people,"toString",{configurable:!0,enumerable:!0,writable:!0,value:function(){return u.toString(1)+" (stub)"}}),o="init capture register register_once register_for_session unregister unregister_for_session getFeatureFlag getFeatureFlagResult isFeatureEnabled reloadFeatureFlags updateEarlyAccessFeatureEnrollment getEarlyAccessFeatures on onFeatureFlags onSessionId getSurveys getActiveMatchingSurveys renderSurvey canRenderSurvey getNextSurveyStep identify setPersonProperties group resetGroups setPersonPropertiesForFlags resetPersonPropertiesForFlags setGroupPropertiesForFlags resetGroupPropertiesForFlags reset get_distinct_id getGroups get_session_id get_session_replay_url get_property getSessionProperty createPersonProfile opt_in_capturing opt_out_capturing has_opted_in_capturing has_opted_out_capturing clear_opt_in_out_capturing debug captureException".split(" "),n=0;n<o.length;n++)g(u,o[n]);e._i.push([i,s,a])},e.__SV=1)}(document,window.posthog||[]);
posthog.init(${JSON.stringify(token)}, { api_host: ${JSON.stringify(apiHost)}, defaults: "2026-08-30", autocapture: true, capture_exceptions: true, capture_performance: { web_vitals: true } });`;
      return new Response(bootstrap, { headers: {
        "content-type": "application/javascript; charset=utf-8",
        "cache-control": "no-store",
        "x-content-type-options": "nosniff"
      }});
    }
    if (url.pathname.startsWith("/api/")) {
      if (!env.API || typeof env.API.fetch !== "function") {
        return Response.json({ error: "online_api_unavailable" }, {
          status: 503,
          headers: { "cache-control": "no-store" }
        });
      }
      return env.API.fetch(request);
    }
    if (!env.ASSETS || typeof env.ASSETS.fetch !== "function") {
      return new Response("VEK GAMES assets are unavailable", { status: 503 });
    }
    return env.ASSETS.fetch(request);
  }
};
