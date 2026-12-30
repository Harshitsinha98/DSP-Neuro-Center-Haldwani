// Forwards /api/* to the API Worker through a service binding, on the custom domain
// and on *.pages.dev alike. The request is forwarded untouched so the visitor's
// CF-Connecting-IP (used for rate limits) and the WhatsApp webhook signature stay intact.
export const onRequest = (ctx: { request: Request; env: { API: { fetch(r: Request): Promise<Response> } } }) => ctx.env.API.fetch(ctx.request);
