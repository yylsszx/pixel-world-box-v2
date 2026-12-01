// POST /api/save/backup —— 云端存档备份 {device, slot, name, payload} → KV
import { SAVE_PAYLOAD_MAX, jsonBody, jsonRec, hasSaveKV, saveKey, validateDevice, validateSlot } from '../../_lib.js';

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
  if (!rec) return jsonBody(400, { error: '请求体须为 JSON 对象' });
  const { device, slot } = { device: rec.device, slot: rec.slot };
  if (!validateDevice(device)) return jsonBody(400, { error: 'device 备份码格式不合法（应为 pwb- 前缀 16-32 位随机十六进制）' });
  if (!validateSlot(slot)) return jsonBody(400, { error: 'slot 须为 0-99 的整数' });
  if (typeof rec.payload !== 'string' || !rec.payload.trim()) return jsonBody(400, { error: 'payload 不能为空' });
  if (rec.payload.length > SAVE_PAYLOAD_MAX) return jsonBody(413, { error: `存档超过大小上限（${Math.round(SAVE_PAYLOAD_MAX / 1000)}KB）` });
  const name = typeof rec.name === 'string' ? rec.name.slice(0, 60) : '';
  try {
    await env.SAVES_KV.put(saveKey(device, slot), rec.payload, {
      metadata: { name, savedAt: Date.now(), size: rec.payload.length },
    });
  } catch (e) {
    const msg = String(e && e.message ? e.message : e);
    if (/exceed|429|limit/i.test(msg)) return jsonBody(429, { error: '云端写入配额已满（免费版每日约 1000 次写入），请明日再试或减少备份频率' });
    return jsonBody(500, { error: `云端写入失败：${msg}` });
  }
  return jsonBody(200, { ok: true, device, slot, savedAt: Date.now() });
}
