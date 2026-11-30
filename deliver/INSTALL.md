# 安装说明（成品）

## 交付物

| 文件 | 说明 |
|---|---|
| `Pairly-unsigned.ipa` | 0.76 MB，arm64 真机包，含原生后台定位插件 |
| `manifest.plist` | OTA 安装用的清单（可选） |

- bundle id: `top.pairly.app`
- 二进制: 64-bit Mach-O (arm64)，含 `Capacitor.framework`
- 已编译进二进制的我们的代码: `PairlyTrackerPlugin` / `SamplingPolicy` / `PointSpool` / `UploadQueue`
- Info.plist 已含: `UIBackgroundModes=location`、三个定位用途说明、`NSMotionUsageDescription`

## 这是"未签名"包，需要一步签名才能装上

iOS 的安全模型要求每个安装到手机上的 app 都有 Apple 认可的签名。这个包是在 GitHub 的 macOS
机器上编译出来的，**没有你的 Apple ID 证书**，所以它是未签名的状态。

这不影响使用，只是需要用一个工具替它签名。两种方式，任选其一：

### 方式 A：AltStore（免费 Apple ID，7 天有效）

1. 电脑装 [AltServer](https://altstore.io/)，用数据线连 iPhone
2. iPhone 装 AltStore
3. 把 `Pairly-unsigned.ipa` 拖进 AltStore → 用你的 Apple ID 签名安装
4. **7 天后需重新签名**（AltStore 会提醒）

### 方式 B：Sideloadly（同样免费 Apple ID）

1. 装 [Sideloadly](https://sideloadly.io/)
2. 选 iPhone、拖入 `Pairly-unsigned.ipa`、填 Apple ID
3. Start → 输入 Apple ID 密码 → 完成

> 用了付费开发者账号（$99/年）则可以签 1 年，且能直接用 TestFlight 分发。

## 装好之后必须做的设置（否则息屏后定位会停）

| 设置 | 路径 | 为什么 |
|---|---|---|
| 位置 → **始终** | 设置 → Pairly → 位置 | 只给"使用期间"的话，一锁屏就停 |
| 精确位置 打开 | 设置 → Pairly → 位置 | 否则精度只有公里级 |
| 后台 App 刷新 打开 | 设置 → Pairly | 允许系统唤醒 app |
| **低电量模式 关闭** | 设置 → 电池 | 低电量模式会暂停后台定位 |

然后在 app 的 **Sharing** 标签里：点 *Request Always permission* → 点 *Start sharing*。

## 服务端

app 登录页要填服务器地址。两种：

1. **同一 wifi**：填电脑的局域网地址，例如 `http://192.168.132.170:8787`
2. **不同网络 / 公司网络限制**：用隧道，运行 `deploy/start-pairly.bat`，
   它会打印一个 `https://xxx.trycloudflare.com` 地址，填这个

启动服务端：双击 `deploy\start-pairly.bat`（会同时起服务和隧道）。

## 账号

- 两台手机各自 **Create an account**
- 一台上点 *Generate invite code*，把 6 位码给另一台
- 另一台输入码 → *Join* → 配对完成

## 自检

装好后这样确认真的在工作：

1. A 手机 Start sharing
2. A 手机锁屏，放口袋，走 5 分钟
3. B 手机看地图，标记应该跟着移动

不动的话按顺序查：Sharing 标签的授权状态 → 是否有 `N queued` 在涨（说明上传失败）→
A 手机能不能打开那个服务器地址。
