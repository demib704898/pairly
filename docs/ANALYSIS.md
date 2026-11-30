# 对标产品逆向分析 → 复刻实现（Pairly）

> 目标样本：App Store `id6474428332` / `com.masseffect.near`
> 官方名：**Lookus: Live location & Safety**（Lifestyle / Utilities，v3.29.0，iOS 15+，Free + 订阅，评分 4.59 / 600 评价）
> 开发方：Chong Qing Code Loop Tech Technology Co., Ltd.（重庆代码循环科技）
> 站点：`lookusglobal.com`（Vue3 营销站，CloudFront 前置）

---

## 1. 能直接观测到的事实

### 1.1 对外暴露面
| 项 | 值 | 来源 |
|---|---|---|
| Bundle ID | `com.masseffect.near` | iTunes Lookup API |
| 后端上报/统计 | `service.codeffect.top/statistic/poke?biz=`、`statistic.codeffect.top/api/poke/events` | 官网 `cf_common.js` |
| 兜底明文 IP 端点 | `http://124.220.33.63:8901/api/poke/events` | 同上（HTTP!） |
| 加密薄封装 | `site.codeffect.top/cf_common/encrypt/index.js` | 同上 |
| 订阅/协议页 | `site.codeffect.top/testpublic_web/index.html#/richPage?hyperlinkId=31` | App Store 描述 |
| 隐私政策/用户协议 | `xcvc766uxt.feishu.cn/wiki/...`（飞书文档托管） | 同上 |
| 官网源码注释泄露作者 | `lijing@codeffect.top`，模板来自 `sandbox-tailwind-template.netlify.app` | 官网 HTML 注释 |

**结论 1**：这是典型的"Vue3 营销站 + 弱鉴权统计中台 + 订阅 H5"组合；多租户统计中台用 `biz` 参数区分产品，说明同一套中台承载多个 App。明文 HTTP 兜底端点意味着同一份遥测可被中间人替换。

### 1.2 产品功能面（截图 + 描述实证）
从 App Store 六张截图与描述可逐条提取功能与 UI 语义：

1. **Real time positioning** —— 双人头像地图气泡（在线态 `in App`/`background`、电量 `80%`、时速 `move4km/h`），底部"我们相距 300m"（`We are apart`）+ 双方所在地名。
2. **Message Reporting** —— 时间轴式"对方状态播报"：到达/离开某地、充电到 2% / 充满 90%、切换流量/WiFi（含 SSID）、走路玩手机、屏幕使用 6 小时、通话 2m33s、未睡觉在解锁手机。
3. **Mobile report** —— 对方设备维度日报：机型 `iphone14`、电量、屏幕使用时长环、解锁次数、最近解锁、WiFi/蜂窝网络使用时段明细、停留地点（`Stay for 1 hour`）。
4. **Looking back at footprints** —— 按天回放轨迹（日期条 `09-08 … today`）+ 停留点列表（`Move for 50 minutes` / `Stay for 40 minutes`）。
5. **Auto check-ins** —— 自动到达/离开/关键停留点播报（描述 #Auto Check-ins）。
6. **Emergency Alert** —— 一键紧急告警带实时位置（描述 #Emergency Alert）。
7. **Privacy in control** —— 暂停共享 / 随时解绑 / 删数据（描述 #Privacy in Control）。
8. **订阅** —— 月/季/年，一份订阅覆盖双方（描述最后段）。

**结论 2**：产品形态 = "情侣定位 + 状态播报 + 停留/轨迹回放 + 设备遥测日报 + 求助"。核心吸引力不在定位本身（系统级 Find My / 微信位置共享已解决），而在**自动化叙事**——把原始传感器变成"对方在干什么"的人话时间轴。

### 1.3 数据模型反推（从 UI 元素倒推表结构）
| UI 元素 | 隐含实体 | 关键字段 |
|---|---|---|
| 地图双气泡 | `locations` | user_id, lat, lng, accuracy, speed, battery, charging, net_type, app_state, ts |
| 状态播报时间轴 | `events`（由规则引擎生成） | user_id, type(arrive/depart/charge/net/screen/call/awake/car), payload, ts |
| 日报 | 聚合视图 | 屏幕时长、解锁次数、网络时段、停留点 |
| 足迹回放 | `places`(停留点) + `location_route` | place_id, enter_at, exit_at, radius, label |
| 自动打卡 | `geofences` | owner_id, target_id, lat, lng, radius, label, notify_in, notify_out |
| 紧急告警 | `alerts`(sos) | from_user, lat, lng, message, ack_at |
| 配对 | `pairs` | a_user, b_user, created_at, status |
| 订阅 | `entitlements` | pair_id, plan, expire_at |

### 1.4 建议评估（逆向之后发现的问题，用于本实现规避）
- 明文 HTTP 兜底上报 → 遥测可被劫持（本实现强制 HTTPS + 签名 + 时钟窗口）。
- 用电量/充电/网络/应用使用作为"播报"，属于**高敏感推断**，截图里"6 小时屏幕使用"这类信息需要显式同意与逐项开关（本实现做成 per-signal 授权）+ 双向可见（也把自己被共享的字段给用户看清楚）。
- 官网泄露开发注释与内网 IP → 发布前清理（本实现没有 SPA 注释泄露）。
- 截图语法错误（"the other party" 直译中文"对方"）→ 英文文案全部重写。

---

## 2. 复刻决策

**不做**：抄 UI 像素、抄图标、抓包复刻其私有协议、破解订阅校验。  
**做**：同品类、同功能面、同数据形态，**自研协议 + 自研 UI + 自研规则引擎**，代码可跑、可测。

### 2.1 技术选型（为什么）
| 层 | 选择 | 理由 |
|---|---|---|
| 服务端 | Node.js 22 原生 `http` + 内建 `node:sqlite` | 零 npm 依赖，离线可跑；不引入供应链风险 |
| 实时 | SSE（`text/event-stream`） | 单向推送足够，比 WS 简单、可穿透代理、自动重连 |
| 客户端 | 原生 ES Module SPA（hash 路由） | 无构建步骤，直接 `node server/index.js` 起；避免 bundler 泄漏源码注释 |
| 地图 | 可换底图的抽象层：默认 Canvas 矢量瓦片占位底图 | 不绑死第三方地图 Key，演示不需要网络 |
| 鉴权 | scrypt 口令 + HMAC 访问令牌 | 标准做法，无第三方库 |
| 规则引擎 | 服务端 `lib/rules.js` 纯函数 | 播报文案可测试、可回放 |

### 2.2 差异化（避免"又一个定位 App"）
1. **逐信号授权**（granular consent）+ 被共享方可实时看到"我共享了什么"。
2. **双向对称**：所有播报都是互相的，没有单向监视。
3. **播报节流**：同类事件合并（如充电百分比只在 5% 台阶播报），防打扰。
4. **离线优先**：客户端本地队列 + 批量补传（对齐样本的"网络不稳导致上传延迟"提示）。

---

## 3. 交付物清单
```
pairly/
  server/            零依赖 Node 服务（API + SSE + 规则引擎 + 模拟器）
  web/               原生 ESM 单页客户端（地图 / 时间轴 / 日报 / 足迹回放 / 设置）
  test/              node:test 用例（鉴权、配对、定位批量、规则、聚合）
  scripts/smoke.mjs  端到端冒烟（起服务 → 注册 → 配对 → 上报 → 取播报）
  docs/              本分析与架构说明
```
启动：`node server/index.js`，浏览器打开 `http://127.0.0.1:8787`。
