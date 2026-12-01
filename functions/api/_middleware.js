// /api/* CORS 预检（跨站中继用法：GitHub Pages 前端把本站填进「中继后端」时浏览器会发 OPTIONS 预检）。
// 仅拦截 OPTIONS——GET/POST 直落到各端点路由文件。
import { CORS_HEADERS } from '../_lib.js';

export async function onRequestOptions() {
  return new Response(null, { status: 204, headers: CORS_HEADERS });
}
