---
name: onboard-deploy-monitor
description: Step-by-step guide for non-coding users and support or QA agents to onboard on quantscript.com, pick a pre-built catalog strategy, connect or create a free DemoTrader.net demo account, deploy safely on PAPER, and monitor or manage live paper deployments. Covers UI routes, DemoTrader credential linking traps, Trading Account vs Virtual Account differences, Audit Log/Fills/Orders checks, Pause/Unpause/Stop safety rules, and troubleshooting. Use when helping a user get started on quantscript.com, deploying a catalog strategy to DemoTrader demo, or troubleshooting a deployed strategy on the dashboard.
---

# Onboard, Deploy & Monitor a Strategy on QuantScript

End-user guide for the no-code journey on `https://www.quantscript.com` with a free **DemoTrader.net** demo (`PAPER`) account, from first visit to verifying live fills and safely pausing or stopping a strategy.

> **Safety rule:** Always verify the **`PAPER`** badge (free demo money) before clicking Deploy. Never connect a funded real-money account, share passwords in chat or files, or deposit funds during onboarding or testing.

## 1. Platform Navigation Map

| Goal | Exact URL / Where to Click | Common Confusion |
|---|---|---|
| Browse pre-built no-code strategies | `/strategies/catalog` (top nav: **Strategies**) | `/catalog` returns 404. `/strategies` shows a public table of other users' active deployments, not the catalog. |
| Compare community performance | `/arena` (top nav: **Arena**) | Public leaderboard (`ACTIVE`, `PAUSED`, `STOPPED`, `ARCHIVED`). Arena detail pages do not yet have a direct Deploy button; return to `/strategies/catalog` to deploy. |
| View your deployed strategy cards | `/dashboard` (top nav: **Dashboard**) | Summary cards only. **Pause / Unpause / Stop** controls live on `/dashboard/strategies`. |
| Pause, Unpause, Update, or Stop strategies | `/dashboard/strategies` (Dashboard -> **Manage Strategies**) | Strategy detail pages (`/dashboard/strategies/<id>`) do not show Pause/Stop buttons. |
| Add, view, or verify broker accounts | `/dashboard/broker-accounts` (Account dropdown -> **Broker Credentials**) | Not in the top nav bar; click your name in the top-right corner first. |
| Run or deploy custom `.qs` code | `/playground` (top nav: **Playground**) | Requires `mode({ type: "live" })` + `broker({ adapter: "demotrader.net" })` to deploy. |

## 2. Step 1: Create Account & Pick a Catalog Strategy

1. Sign up or log in at `https://www.quantscript.com/register` (or `/login`).
   - Note: Even after signing in, the homepage `/` still displays `Get Started` / `Create Account` links; click **Dashboard** or **Strategies** in the top nav bar instead.
2. Open **Strategies** (`/strategies/catalog`). Currently 2 pre-built strategies are offered:
   - **Griddy BTCUSD** (`/strategies/catalog/griddy-dt-demo`): `BTCUSD · 5m`, adaptive grid mean-reversion. Trades 24/7 (including weekends), making it the fastest choice to verify live demo fills immediately.
   - **GoldShip XAUUSD** (`/strategies/catalog/goldship-dt-demo`): `XAUUSD · 5m`, gold scalper/grid. Trades Monday to Friday market hours only (pauses over weekend close).
3. Before clicking **Deploy Now**, inspect `/arena` filtered by `BTCUSD` or `XAUUSD` to review multi-month equity curves, trade frequency, and Max Drawdown (catalog pages currently show text descriptions without historical drawdown previews).

## 3. Step 2: Choose Broker & Connect a Free Demo Account (`PAPER`)

Click **Deploy Now** on the strategy page, then choose **DemoTrader.net** (free demo accounts only). Two paths are available:

### Option A: Create a new free demo account in the wizard (fastest for new users)
- Select **Create a new demo account** (pre-selected by default).
- QuantScript provisions a new DemoTrader.net demo account automatically (first-time setup may require phone/WhatsApp OTP verification).
- Wait until the account appears in `/dashboard/broker-accounts` with status **`active`** and Account type **`PAPER`**.

### Option B: Use an existing DemoTrader.net demo account
- Select **Use an existing account**, then pick your saved **`PAPER`** credential.
- Confirm the binding summary (`Broker: DemoTrader.net`, `Symbol`, `Timeframe`, `Allocated capital`) before clicking **Deploy**.
- **If adding credentials manually at `/dashboard/broker-accounts` -> `Add Credentials`:**
  - Enter **Email** (DemoTrader login), **Password**, and **Trading Account Login** (your 5-digit DemoTrader account number shown in the bottom-left footer of `web.demotrader.net`; ignore the `"e.g. 22"` placeholder).
  - **Google-OAuth trap:** If you registered on `web.demotrader.net` with *"Sign in with Google"* and never set an email password, manual Email + Password linking will fail. Either use DemoTrader's password-reset flow to set a password first, or use **Option A** so QuantScript provisions a linked demo account directly.
  - **Shared margin warning:** Multiple strategies deployed onto the same DemoTrader account share one broker balance and margin pool, even though each strategy tracks its own **Virtual Account** capital allocation.

## 4. Step 3: Verify Execution & Monitor Your Deployed Strategy

After clicking **Deploy**, QuantScript opens `/dashboard/strategies/<id>`. Check health in this order:

1. **Header & Account Badge:**
   - Confirm **`ACTIVE`** and **`Account type: PAPER`** (cards on `/dashboard` show `ACTIVE` + `PAPER`).
2. **Audit Log tab (check first):**
   - Look for `INFO · deployment.status_changed · Deployment created (active)`.
   - On open markets (e.g. `BTCUSD` 24/7), look for `NOTICE · trade.requested` and terminal `NOTICE · trade.filled` entries showing side, size, symbol, and fill price.
   - On closed weekend markets (`XAUUSD`, `EURUSD`), `session.rest` / `Last Bar: —` with zero errors is normal until market open.
3. **Account tab (Open Positions, Fills & Orders):**
   - **Open Positions (`Live from broker`):** Shows active positions, entry price, SL/TP, Margin (`—` when per-position margin is not split by the broker), and unrealized P&L.
   - **Fills (`Live from broker`):** Defaults to the **`OUT`** filter (closed exits only). A newly opened entry shows `"No OUT fills on this page"` even when the header counts `Fills (N total)`; switch the dropdown from **`OUT`** to **`ALL`** (or **`IN`**) to see entry fills.
   - **Orders:** Lists orders with a dedicated **`Fill Price`** column for executed market orders (`Price` shows `—` for market orders).
4. **Trading Account vs Virtual Account:**
   - **Trading Account:** Shared broker-wide balance, equity, **Used Margin**, **Free Margin**, and **Margin Level** across all strategies on that DemoTrader account. Check this card for real margin health.
   - **Virtual Account:** Isolated per-strategy balance, equity, realized/unrealized P&L, and total P&L based on allocated capital (`Used Margin` and `Free Margin` show `—` because margin is tracked broker-wide on Trading Account).
5. **Performance (`/dashboard/deployment/analytics/<id>`):**
   - Splits **`Closed Trades`** and **`Open Positions`** cleanly.
   - Annualized risk ratios (`Sharpe Ratio`, `Sortino Ratio`, `Calmar Ratio`, `Volatility (ann.)`, `CAGR`) display `—` until at least 7 days of equity history accumulate.
6. **Arena Visibility (`Private` vs Public):**
   - Newly deployed strategies default to **`Private`** on `/dashboard` and `/dashboard/strategies`. Toggle only if you want to publish the deployment to `/arena`.

## 5. Step 4: Adjust Parameters, Pause, Unpause, or Stop Safely

### Adjusting Parameters
- Open `/dashboard/strategies/<id>` -> click **Parameters**.
- Changes apply on the next execution cycle and affect only new orders (existing open positions keep their original size and SL/TP).
- **Script update caution:** Parameter overrides are stored by positional ID (`input_int_1`, `input_string_1`, etc.). After clicking **Update** on a catalog strategy, re-open **Parameters** to confirm each value still maps to the intended input.

### Pausing or Stopping a Strategy
1. Go to **Dashboard -> Manage Strategies** (`/dashboard/strategies`). Pause and Stop controls are in the table view, not on the strategy detail page.
2. **Check Open Positions before clicking `Pause` or `Stop`:**
   - **`Pause`** executes immediately with no confirmation dialog and switches to **`Unpause`**.
   - Pausing halts strategy logic, but already-open broker positions stay open on DemoTrader.net. Close open positions manually on `web.demotrader.net` (or verify each has broker-side SL/TP) if you do not want unmanaged floating exposure.
3. Stop and remove all deployments linked to a broker credential before deleting it in `/dashboard/broker-accounts`.

## 6. Quick Troubleshooting Reference

| Symptom | Likely Cause | Action |
|---|---|---|
| `quantscript.com/catalog` shows 404 | Short URL is not redirected | Open `/strategies/catalog` (or click **Strategies** in top nav). |
| Newly deployed `XAUUSD` / `EURUSD` shows no fills | Forex/Gold weekend market close | Normal; test with **Griddy BTCUSD** (24/7) for instant verification, or wait for market open. |
| `Fills` shows `"No OUT fills on this page"` | Filter defaults to `OUT` (exits only) | Switch the Fills dropdown from `OUT` to `ALL` or `IN`. |
| Cannot find `Pause` or `Stop` on strategy detail page | Controls live in the Manage table | Go to **Dashboard -> Manage Strategies** (`/dashboard/strategies`). |
| Cannot save DemoTrader credentials manually | Account created via Google OAuth (no password) | Use **Create a new demo account** in the deploy wizard, or set an email password in DemoTrader first. |
| `Mark real` / `Mark paper` buttons are greyed out | Account type is auto-detected from broker | Normal for broker-verified accounts (`PAPER` / `REAL`); manage at `/dashboard/broker-accounts`. |
