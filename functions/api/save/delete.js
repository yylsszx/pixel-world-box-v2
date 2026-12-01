// POST /api/save/delete —— 删除云端存档 {device, slot}
import { hasSaveKV, jsonBody, jsonRec, saveKey, validateDevice, validateSlot } from '../../_lib.js';

export async function onRequestGet() {
  return jsonBody(405, { error: 'POST only' });
}

export async function onRequestPost(context) {
  const { request, env } = context;
  if (!hasSaveKV(env)) return jsonBody(503, { error: '本部署未启用云存档（KV 未绑定）' });
  let body;
  try {
    body = await request.json();
  } catch {
    return jsonBody(400, { error: '请求体不是合法 JSON' });
  }
  const rec = jsonRec(body);
  const device = rec?.device;
  const slot = Number(rec?.slot);
  if (!validateDevice(device)) return jsonBody(400, { error: 'device 备份码格式不合法' });
  if (!validateSlot(slot)) return jsonBody(400, { error: 'slot 须为 0-99 的整数' });
  try {
    await env.SAVES_KV.delete(saveKey(device, slot));
  } catch (e) {
    return jsonBody(500, { error: `云端删除失败：${String(e && e.message ? e.message : e)}` });
  }
  return jsonBody(200, { ok: true });
}
