# 服务端怎么让手机访问到

这一步是整个部署里唯一有环境依赖的环节，先把结论说清楚：

| 方案 | 适用场景 | 本机验证结果 |
|---|---|---|
| **同一 wifi（局域网 IP）** | 手机和电脑连同一个路由器 | ✅ 可用（`http://192.168.132.170:8787` 实测通） |
| **隧道（Cloudflare）** | 手机在外网/公司网 | ❌ 本机网络阻断（见下） |
| **VPS / 云服务器** | 长期稳定、双人异地 | ✅ 推荐，最可靠 |

## 方案一：同一 wifi（最简单）

双击 `deploy\start-pairly.bat`，或用：

```bat
set PAIRLY_HOST=0.0.0.0
node server\index.js
```

它会打印本机局域网地址，例如 `http://192.168.132.170:8787`。
把这个填进 iPhone app 的 **Server** 字段。

**注意**：电脑和手机必须在同一个 wifi 下；且电脑的防火墙要放行 8787 端口
（Windows 首次运行 node 会弹窗询问，选“允许专用网络”）。

## 方案二：VPS（推荐，长期用）

隧道走不通时这是最稳的路。一台 1 核 1G 的小机器足够。

```bash
# 1. 装 Node 22
curl -fsSL https://deb.nodesource.com/setup_22.x | sudo -E bash -
sudo apt install -y nodejs

# 2. 放代码
sudo mkdir -p /opt/pairly && cd /opt/pairly
# 把 pairly 目录里的 server/ package.json 传上来（scp 或 git clone）

# 3. 用仓库里现成的 systemd 单元
sudo cp deploy/pairly.service /etc/systemd/system/
sudo useradd -r -s /usr/sbin/nologin pairly
sudo mkdir -p /var/lib/pairly && sudo chown pairly: /var/lib/pairly
sudo systemctl daemon-reload
sudo systemctl enable --now pairly
```

然后有两种方式让手机访问：

**A. 直接用 IP**（最简单，但要开端口）
```bash
sudo ufw allow 8787/tcp
```
app 里填 `http://<VPS公网IP>:8787`

**B. 套一层 HTTPS**（推荐，Apple 对明文 HTTP 更严格）
用 Caddy 自动签证书，一条命令：
```bash
sudo apt install -y caddy
echo 'pairly.example.com {
    reverse_proxy 127.0.0.1:8787
}' | sudo tee /etc/caddy/Caddyfile
sudo systemctl reload caddy
```
app 里填 `https://pairly.example.com`

## 为什么隧道在本机不通（如实记录）

我实测了三条路，都失败，且都不是配置问题：

```
1. trycloudflare 匿名隧道 → 429 Tunnelstore request failed（按 IP 限流，重试后拿到 URL）
2. 拿到 URL 后访问 → Cloudflare 1033 / HTTP 530
3. cloudflared 调试日志 → failed to dial to edge with quic: timeout: no recent network activity
   强制 --protocol http2 → 同样注册不上
```

根因：这台机器所在的网络（`LDC.COM` 域 + 代理）会中断 cloudflared 到 Cloudflare 边缘的
长连接。相比之下 `api.github.com` 的 HTTPS 是通的，所以不是全面断网，而是**长连接被干扰**。

换一台网络干净的机器（家里电脑、VPS）隧道就能用。脚本本身是好的，我已做了
429 自动退避重试。只是这个网络环境用不了。

## 校验服务端是否正常

```bash
curl http://127.0.0.1:8787/healthz
# {"ok":true,"users":N,"pairs":N,...}
```

手机连不上时按顺序排查：
1. 手机浏览器打开 `http://<电脑IP>:8787/healthz` —— 打不开就是网络/防火墙
2. 电脑上 `Get-NetTCPConnection -LocalPort 8787 -State Listen` —— 应该看到 `0.0.0.0:8787`
3. 确认启动时设了 `PAIRLY_HOST=0.0.0.0`（默认只听 127.0.0.1，手机永远连不上）
