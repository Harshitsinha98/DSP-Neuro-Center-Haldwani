// Temporary bridge for *.pages.dev hosts: forwards /api/* to the API Worker through a
// service binding. Once the custom domain is attached, a Worker route serves /api/* directly
// and this file can be deleted. The request is forwarded untouched so the visitor's
// CF-Connecting-IP (used for rate limits) and the WhatsApp webhook signature stay intact.
export const onRequest = (ctx: { request: Request; env: { API: { fetch(r: Request): Promise<Response> } } }) => ctx.env.API.fetch(ctx.request);
