# 开源素材致谢（ASSETS CREDITS）

## v0.96 建筑/植被/地形美术管线

### The Human Box（主要来源）

本版本的全部人形美术（种族/年龄/服装/发型生成器、身体规范、着色与描边方法）以及美术方向文档
（「Drawn, not generated」原则、INK 暖色描边、左上光源、三平色规范、剪影优先）
提取自 **thehumanbox**（MIT License）。

- 项目：<https://github.com/1homsi/thehumanbox>
- 许可：MIT（<https://github.com/1homsi/thehumanbox/blob/main/LICENSE>）
- 提取内容：
  - `people.png` 的人形体系（32×32 单元格、脚底 25 行、成人 16px 高、
    4 帧行走 + 身体下沉、双朝向独立着色、5 时代服装库、6 外观变体、
    6 块肤 ramp / 6 块发 ramp / 婴儿襁褓 / 长者灰发与拐杖）——
    本仓库将生成器移植为运行时参数化画家（`src/lib/game/art/people.ts`），
    并扩展了 12 个种族变体与王国衣色 ramp。
  - `fauna-layout.ts` 的 8 种动物像素网格（兔/鹿/野猪/鸟/金鸟/狼/犬/鱼）——
    原样移植（含手工描边，`src/lib/game/art/fauna.ts`）。
  - `pixel-art/palette.ts` 的 46 色 Apollo 主色板（AdamCYounis 作）及
    ROOF/WALL 材质梯（`src/lib/game/art/palette.ts`）。
  - `vegetation-sprites.ts` 的 9 种植被网格（阔绿橡/密暗橡/锥形松/暗针叶松/
    白桦/秋红橡/秋金橡/冬季秃枝/仙人掌/灌木）—— 原样移植含专属植被色板
    （`src/lib/game/art/vegetation.ts`）。
  - `pixel-art/buildings/kit.ts` 的建筑作画体系（legend 字母调色、slabRoof
    瓦垄正坡顶、gable 山墙、wall 受光墙、雉堞、窗/门/烟囱印模）—— 移植为
    CharArt 字符画布套件（`src/lib/game/art/structures.ts`），20 种建筑画家
    为本仓库按同一规范新绘。
  - `pixel-art/` 全建筑库 1:1 移植（v1.1.0 #96）：`art.ts`（像素画布）/ 
    `buildings/`（homes/homes-early/trades/civic/faith/towers/industry/farm/
    landmarks/modern/props/wear/house-forms/shapes 共 16 文件，~178 种建筑
    画作）—— 落地为 `src/lib/game/art/apollo/`（营造图鉴 + 时代演化宅邸 +
    文明街饰），`building-painters/{kit,sprite,shadow}.ts` 的烘焙缓存与落影
    几何移植为 `apollo/sprite.ts`；`building-draw/footprint-table.ts` 的脚印
    表移植为 `apollo/footprints.ts`；`buildings/index.ts` 的 DRAWN/FLAT 注册
    表原样保留于 `apollo/buildings/index.ts`。
  - `pixel-fauna.ts` 的 17 种动物网格 1:1 移植（v1.1.0 #96：牛/猫/鸭/鳄/猴/
    山羊/象/狮/斑马/北极熊/袋鼠/猫头鹰/蜜蜂/青蛙/鲸/外星人/飞碟，含共享
    字母调色板）—— `src/lib/game/art/apollo-fauna.ts`。
  - `art-palette.ts` 的地形色（OCEAN 六梯 / GRASS / SAND / ROCK / SNOW /
    BIOME_TONES）—— 用于地形基色调色（`src/lib/game/constants.ts`）。

The Human Box 的上游与致谢链在此完整保留：

### Apollo Palette

- 46 色主色板出自 AdamCYounis 的 Apollo 色板（经 The Human Box 引入本项目）。
- 参考：<https://github.com/AdamCYounis>

### 其他

- 本版本新增绘制的动物/怪物/载具网格（羊/熊/企鹅/骆驼/蝎/蛇/马/鸡/猪/狐/蟹/龟/鲨/鹰/
  龙/恶魔/天使/凤凰/树人/巫妖/巨魔/食人魔/克拉肯/沙虫/蛇怪/九头蛇/独木舟/帆船/轮船/商队/巡逻机）
  与全部建筑网格（住宅/王都/箭塔/农田/兵营/城堡/港口/图书馆/集市/神殿/城墙/渔场/
  冲车/投石机/矿井/海带田/石油平台/大金字塔/大灯塔/大教堂及其时代/施工阶段变体）
  按上述同一套规范（Apollo 色板、INK 描边、三平色、左上光源）手绘，
  为本仓库原创内容，与游戏源码同许可。
- 本仓库游戏源码许可不变（仅供学习交流）。
