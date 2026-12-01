// GET /api/save/get?device=&slot= —— 读取云端存档
import { hasSaveKV, jsonBody, saveKey, validateDevice, validateSlot } from '../../_lib.js';

export async function onRequestGet(context) {
  const { request, env } = context;
  if (!hasSaveKV(env)) return jsonBody(503, { error: '本部署未启用云存档（KV 未绑定）' });
  const url = new URL(request.url);
  const device = url.searchParams.get('device') ?? '';
  const slot = Number(url.searchParams.get('slot'));
  if (!validateDevice(device)) return jsonBody(400, { error: 'device 备份码格式不合法' });
  if (!validateSlot(slot)) return jsonBody(400, { error: 'slot 须为 0-99 的整数' });
  let payload;
  try {
    payload = await env.SAVES_KV.get(saveKey(device, slot), 'text');
  } catch {
    payload = null;
  }
  if (payload === null || payload === undefined) return jsonBody(404, { error: '该云端槽位没有存档' });
  return jsonBody(200, { device, slot, payload });
}
