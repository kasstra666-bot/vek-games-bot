export default {
  async fetch(request, env) {
    const url = new URL(request.url);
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
