// ============ Apollo 建筑图鉴注册表 ============
// THB 全库 kind → 中文名 / 分类 / 脚印。营造神力（god build brush）与
// 文明道具点缀（civ props）共用此表。分类面向玩家直觉排序：
// 民居 → 商铺 → 市政 → 信仰 → 塔楼 → 农庄 → 工业 → 地标 → 现代 → 街饰。

import { DRAWN, FLAT } from './buildings/index'
import { FOOTPRINTS } from './footprints'

export interface ApolloKindInfo {
  kind: string
  name: string
  cat: ApolloCat
  /** 脚印（格；sprite 烘焙用） */
  fw: number
  fh: number
  /** 贴地物（无高度不投影） */
  flat: boolean
}

export type ApolloCat = 'homes' | 'shops' | 'civic' | 'faith' | 'towers' | 'farm' | 'industry' | 'landmarks' | 'modern' | 'props'

export const APOLLO_CATS: { id: ApolloCat; label: string }[] = [
  { id: 'homes', label: '民居' },
  { id: 'shops', label: '商铺' },
  { id: 'civic', label: '市政' },
  { id: 'faith', label: '信仰' },
  { id: 'towers', label: '塔楼' },
  { id: 'farm', label: '农庄' },
  { id: 'industry', label: '工业' },
  { id: 'landmarks', label: '地标' },
  { id: 'modern', label: '现代' },
  { id: 'props', label: '街饰' },
]

/** kind → 中文名（按 DRAWN 注册序手工命名）。 */
const NAMES: Record<ApolloCat, string[]> = {
  homes: [
    'Hut:席棚', 'House:民居', 'Manor:邸宅', 'TownHouse:排屋', 'Apartment:公寓', 'Skyscraper:摩天楼',
    'Tent:帐篷', 'Longhouse:长屋',
  ],
  shops: [
    'Bakery:面包坊', 'Butcher:肉铺', 'Fishmonger:鱼档', 'Cheesemonger:奶酪铺', 'Tailor:裁缝铺',
    'Cobbler:鞋匠铺', 'ClothingShop:服装店', 'Jeweler:珠宝行', 'Apothecary:药铺', 'Herbalist:草药铺',
    'Barbershop:理发店', 'Scribe:抄写房', 'BookStore:书店', 'Cafe:咖啡馆', 'Restaurant:餐馆',
    'PostOffice:邮局', 'Goldsmith:金匠铺', 'Pharmacy:药房', 'Clinic:诊所', 'Spa:浴所',
    'Supermarket:超市', 'MallShop:商场铺位', 'Tavern:酒馆', 'Inn:客栈', 'Brewery:酿酒厂',
    'Bathhouse:澡堂', 'Hotel:旅馆', 'GuildHall:会馆', 'ArtGallery:美术馆', 'MusicHall:音乐厅',
    'Theatre:剧院', 'Kennel:犬舍',
  ],
  civic: [
    'Bank:银行', 'Courthouse:法院', 'CityHall:市政厅', 'Library:图书馆', 'Museum:博物馆',
    'School:学校', 'University:大学', 'Stadium:体育场', 'TrainStation:火车站', 'PoliceStation:警察局',
    'FireStation:消防局',
  ],
  faith: [
    'Temple:神殿', 'Cathedral:大教堂', 'Mosque:清真寺', 'Synagogue:会堂', 'Pagoda:宝塔',
    'Stupa:舍利塔', 'Mausoleum:陵寝',
  ],
  towers: [
    'Castle:城堡', 'Barracks:兵营', 'Watchtower:哨塔', 'Wall:城墙', 'Gate:城门', 'Tower:塔楼',
    'Lighthouse:灯塔', 'Lighthouse2:灯塔·双翼', 'ClockTower:钟楼', 'Observatory:天文台',
    'WaterTower:水塔', 'RadioTower:无线电塔', 'Windmill:风车磨坊', 'Mill:磨坊', 'Watermill:水磨',
  ],
  farm: [
    'Silo:筒仓', 'Barn:谷仓', 'Stable:马厩', 'Ranch:牧场', 'Greenhouse:温室', 'Greenhouse2:温室·拱顶',
    'Vineyard:葡萄园', 'Orchard:果园', 'Garden:花园', 'MushroomFarm:菇圃', 'Pen:围栏', 'Granary:粮仓',
    'Market:集市',
  ],
  industry: [
    'Factory:工厂', 'Forge:锻炉', 'Smithy:铁匠铺', 'SawMill:锯木厂', 'Tannery:制革厂',
    'Refinery:精炼厂', 'PowerPlant:发电厂', 'Warehouse:货栈', 'Hangar:机库', 'Mine:矿井',
    'Quarry:采石场', 'Garage:车库', 'AutoShop:汽修铺', 'Drydock:干船坞', 'Shipyard:船厂', 'Workshop:工坊',
  ],
  landmarks: [
    'Pyramid:金字塔', 'Ziggurat:塔庙', 'Coliseum:斗兽场', 'TriumphalArch:凯旋门', 'Obelisk:方尖碑',
    'Monument:纪念碑', 'Statue:雕像', 'Plaza:广场', 'Pond:池塘', 'Reservoir:水库', 'Cemetery:墓园',
    'PlayGround:游乐场', 'Aquaculture:水产场', 'ParkingLot:停车场', 'SolarArray:光伏阵列',
    'Aqueduct:渡槽', 'Bridge:桥梁', 'Dock:码头', 'Marina:游艇港', 'Port:港口',
  ],
  modern: [
    'Hospital:医院', 'Hospital2:医院·高层', 'Datacenter:数据中心', 'ResearchLab:研究所', 'Studio:摄影棚',
    'Airport:机场', 'GasStation:加油站', 'OfficeTower:写字楼', 'Spaceport:航天港', 'OrbitalLift:轨道天梯',
    'FusionPlant:聚变电厂', 'NeuralHub:神经中枢', 'AiCore:AI 核心', 'Biodome:生态穹顶', 'Cryolab:低温实验室',
    'NanoFab:纳米工厂', 'WindTurbine:风力发电机', 'WindFarm:风电场', 'Hyperloop:超级高铁', 'Maglev:磁悬浮',
    'Megastructure:巨构',
  ],
  props: [
    'Well:水井', 'Lamppost:灯柱', 'StreetLight:路灯', 'MarketStall:集市摊位', 'FoodCart:小吃车',
    'Kiosk:报刊亭', 'GraveStone:墓碑', 'Shrine:神龛', 'FlagPole:旗杆', 'Fountain:喷泉',
    'Fountain2:大喷泉', 'Bench:长椅', 'Signpost:路牌', 'Cart:板车', 'Fence:栅栏', 'Gallows:绞架',
    'BillBoard:广告牌', 'TelephonePole:电线杆', 'SatelliteDish:卫星锅', 'RoboticArm:机械臂',
    'Drone:无人机', 'HoloBoard:全息牌', 'NeonSign:霓虹招牌', 'ArcadeBox:街机', 'ChargingStation:充电站',
    'SolarPanel:光伏板', 'BusStop:公交站', 'Dovecote:鸽舍', 'Crosswalk:斑马线', 'FoodTruck:餐车',
    'Substation:变电站', 'Crane:起重机', 'Pavilion:凉亭', 'Gazebo:露台', 'Bandstand:音乐台',
  ],
}

/** 全量图鉴（DRAWN 里注册过画作才收录）。 */
export const APOLLO_KINDS: ApolloKindInfo[] = (() => {
  const out: ApolloKindInfo[] = []
  for (const cat of Object.keys(NAMES) as ApolloCat[]) {
    for (const entry of NAMES[cat]) {
      const i = entry.indexOf(':')
      const kind = entry.slice(0, i)
      const name = entry.slice(i + 1)
      if (!(kind in DRAWN)) continue // 测试表里画漏的 kind 不入册
      const [fw, fh] = FOOTPRINTS[kind] ?? [1, 1]
      out.push({ kind, name, cat, fw, fh, flat: FLAT.has(kind) })
    }
  }
  return out
})()

export const APOLLO_BY_KIND: Record<string, ApolloKindInfo> = Object.fromEntries(
  APOLLO_KINDS.map((k) => [k.kind, k]),
)

export function apolloName(kind: string): string {
  return APOLLO_BY_KIND[kind]?.name ?? kind
}

/** 图鉴规模。 */
export const APOLLO_COUNT = APOLLO_KINDS.length
