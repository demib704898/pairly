# Internal deployment

Practical steps for running Pairly for yourself and one other person, without
anything going through an app store.

Three things have to exist:

1. a **server** that is always reachable from both phones
2. an **iPhone build** on each phone
3. **two accounts paired** to each other

---

## 1. The server

A phone that can only see your partner while your laptop happens to be open is
not useful, so the server needs to stay up.

### On a Linux box or VPS (recommended)

```bash
sudo apt install -y nodejs            # Node 22+
git clone <repo> /opt/pairly
sudo useradd -r -s /usr/sbin/nologin pairly
sudo mkdir -p /var/lib/pairly && sudo chown pairly: /var/lib/pairly

sudo cp /opt/pairly/deploy/pairly.service /etc/systemd/system/
sudo systemctl daemon-reload
sudo systemctl enable --now pairly
journalctl -u pairly -f
```

The unit file binds `0.0.0.0:8787` and keeps the database in
`/var/lib/pairly` so a redeploy cannot wipe it.

If the box is not on the same network as the phones you need a route to it:
Tailscale (`tailscale up`, then use the `100.x` address) is the least painful
option and avoids opening a port to the internet.

### On Windows

```bat
deploy\run-server.bat
```

Double-click it; the window prints the LAN addresses to use. For an always-on
machine, register it as a service with NSSM:

```bat
nssm install Pairly "C:\Program Files\nodejs\node.exe" "server\index.js"
nssm set Pairly AppDirectory D:\path\to\pairly
nssm set Pairly AppEnvironmentExtra PAIRLY_HOST=0.0.0.0
nssm start Pairly
```

### Accounts

Create them once from the command line (the app can also register now, but this
is the deterministic path):

```bash
curl -s -X POST http://127.0.0.1:8787/api/auth/register \
  -H 'content-type: application/json' \
  -d '{"email":"a@home","password":"a-long-password","display_name":"Avery"}'
```

Repeat for the second person, then pair them in the app (see step 3).

---

## 2. The iPhone build

You need either a Mac or the GitHub Actions runner. See
[`../mobile/README.md`](../mobile/README.md) for the full flow; the short version:

```bash
cd mobile
npm install
./build.sh --device --team <YOUR_TEAM_ID> --install
```

With no Mac: push the repo, run the **iOS** workflow, download `Pairly.ipa`, and
sideload it with AltStore or Sideloadly using a free Apple ID. A free-ID
sideload expires after **7 days** and must be refreshed; a paid developer
account signs for a year.

Install on both phones.

---

## 3. Pair the two accounts

On phone A: sign in → **Generate invite code** → read the 6 characters.
On phone B: sign in → type the code → **Join**.

Both are now paired and each sees the other. Pairing is one-to-one: an account
already in a pair has to unpair before joining another.

---

## 4. Make background tracking actually work

iOS is aggressive here, and a missed setting looks exactly like a bug.

| Setting | Where | Why |
|---|---|---|
| Location → **Always** | Settings → Pairly → Location | anything less stops when the screen locks |
| Background App Refresh → on | Settings → Pairly | lets the app be woken |
| **Low Power Mode → off** | Settings → Battery | iOS pauses background location under LPM |
| Precise Location → on | Settings → Pairly → Location | otherwise fixes are ~km-accurate |

Then in the app's **Sharing** tab: tap *Request Always permission*, then
*Start sharing*. The state line should read `Sharing · N queued`.

Verify it is really working:

1. Start sharing on phone A.
2. Lock phone A, put it in a pocket, walk for five minutes.
3. On phone B, the map marker should have moved.

If the marker does not move, check in this order: the Sharing tab's
authorization line, then whether points are queued (`N queued` climbing means
uploads are failing), then whether phone A can reach the server at all.

---

## What was verified vs. assumed

Verified by automated checks (`npm test`, `mobile/scripts/ui-check.mjs`, etc.):

- the API, pairing, narration rules, and the web client — 25 + 22 + 18 checks
- the iOS web shell against the real server — 27 checks, including register,
  invite, and pairing end to end
- the Xcode project structure and Info.plist keys — 38 checks
- the shared sampling policy — 20 checks

**Not verified: anything requiring Xcode or a physical iPhone.** No `.ipa` has
been produced on this machine, and the Swift files have not been through a
compiler. The first `xcodebuild` run (locally or in CI) is the real test of
those.
