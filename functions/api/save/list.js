// GET /api/save/list?device=&cursor= —— 云端存档清单（KV list by prefix）
import { hasSaveKV, jsonBody, jsonRec, saveKey, validateDevice } from '../../_lib.js';

export async function onRequestGet(context) {
  const { request, env } = context;
  if (!hasSaveKV(env)) return jsonBody(503, { error: '本部署未启用云存档（KV 未绑定）' });
  const url = new URL(request.url);
  const device = url.searchParams.get('device') ?? '';
  if (!validateDevice(device)) return jsonBody(400, { error: 'device 备份码格式不合法' });
  const cursor = url.searchParams.get('cursor') ?? undefined;
  let page;
  try {
    page = await env.SAVES_KV.list({ prefix: `save:${device}:`, cursor: cursor || undefined });
  } catch (e) {
    return jsonBody(500, { error: `云端读取失败：${String(e && e.message ? e.message : e)}` });
  }
  const slots = [];
  for (const k of page.keys) {
    const m = jsonRec(k.metadata) ?? {};
    const slotNum = Number(k.name.split(':')[2]);
    if (!Number.isInteger(slotNum)) continue;
    slots.push({
      slot: slotNum,
      name: typeof m.name === 'string' ? m.name : '',
      savedAt: typeof m.savedAt === 'number' ? m.savedAt : 0,
      size: typeof m.size === 'number' ? m.size : 0,
    });
  }
  slots.sort((a, b) => b.slot - a.slot);
  return jsonBody(200, { device, slots, cursor: page.list_complete ? null : page.cursor });
}
