// ============ 世界尺寸（零依赖叶子模块） ============
// v1.16.2 扩容 256×160 → 512×320（面积 ×4）：万单位规模的战场需要与之相称的疆域——
// 同等兵力下人口密度不再拥挤，文明有纵深腹地、军团有战略回旋空间、真实地球模板得以呈现更细的海岸线。
// 旧版 256×160 存档由 applySave 的地图迁移器（migrateLegacyMap）就近放大 ×2 后读入。
// 零依赖：神谕工具目录 / 系统提示词 / 撤销栈等纯数据模块直接 import 本文件，不触 constants 的重依赖图。
export const W = 512; // world width in tiles
export const H = 320; // world height in tiles
/** 旧版世界尺寸（存档迁移器识别旧档的依据） */
export const LEGACY_W = 256;
export const LEGACY_H = 160;
