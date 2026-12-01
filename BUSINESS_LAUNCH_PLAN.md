# BUSINESS_LAUNCH_PLAN.md

> **Evidence-based commercial plan for Aegis. This document describes positioning, known limitations, proposed paid value, customer segments, pricing hypotheses, acquisition strategy, and go/no-go gates. Do not claim these features are live until implemented.**

---

## 1. Product Positioning

**Aegis is a read-only Arbitrum DeFi risk and market-intelligence subscription — not an automated trading or custody product.**

- **Read-only**: Aegis only queries public chain data. It never signs transactions, holds custody, or moves funds on behalf of users.
- **Arbitrum focus**: Primary data sources are Arbitrum One (Uniswap V3, Camelot, Aave) and, where applicable, Arbitrum Nova.
- **Risk + intelligence**: The value proposition centres on monitoring wallet risk, analysing market conditions, and surfacing actionable insights — not executing trades.

---

## 2. Current Code Assessment (As of December 2026)

### 2.1 Scanner
- The codebase contains a real on-chain scanner that can query:
  - **Uniswap V3 / Camelot** WETH-USDC quotes.
  - **Aave** reserve rates.
- This scanner runs via the manual command:
  ```
  npm run scan
  ```
- It is **not** started by the production server automatically. It must be triggered manually.

### 2.2 Dashboard Data
- The dashboard displays **treasury balances, users, positions, and audit entries** — but these are:
  - **In-memory seeded demonstration data.**
  - **Never** real funds or real on-chain snapshot data.
- **Requirement before commercial launch**: This demo data must never be represented or communicated to customers as real.

### 2.3 Authentication
- Current authentication includes:
  - **Hardcoded demo passwords.**
  - **Shared fixed 2FA bypass codes.**
- These must be **removed** before any commercial launch.
- **Scope**: Remove demo auth only — do **not** change the user's actual Render environment credentials.

### 2.4 Database Persistence
- A SQL migration exists in the repository.
- **Runtime database persistence is not wired**. The application restarts from demo state on every restart.
- This means no persistent user data, no persistent audit logs, and no persistent subscription state at runtime.

### 2.5 Trading and Custody
- **No live trading** is proven or implemented.
- **No customer asset management** is proven or implemented.
- These must remain out of scope for the commercial MVP.

---

## 3. Proposed Paid Value (Future MVP — Not Yet Live)

> **The following features are proposed for a future paid tier. They are not currently live. Do not market them as existing functionality.**

| Feature | Description |
|---|---|
| Read-only wallet / market risk monitoring | Continuously monitor wallet exposure, concentration risk, and market conditions on Arbitrum. |
| Health-factor &amp; liquidation-distance alerts | Notify users when their Aave (or similar) health factor approaches dangerous thresholds. |
| Oracle / RPC freshness heartbeat | Track whether on-chain data sources (oracles, RPC endpoints) are delivering fresh data. Alert on stale data. |
| Multi-wallet portfolio view | Aggregate and visualise exposure across multiple wallets in one dashboard. |
| Cross-venue spread analysis | Compare prices across Uniswap V3, Camelot, and other venues — net of gas and liquidity depth. |
| Auditable historical risk reports | Generate time-bound, tamper-evident reports of portfolio risk metrics for compliance and review. |

---

## 4. Customer Segments

| Segment | Use Case |
|---|---|
| **DeFi borrowers** | Monitor health factor, avoid liquidation, understand collateral risk. |
| **DAO / treasury operators** | Multi-wallet risk visibility, compliance-grade audit trails. |
| **Small funds** | Portfolio concentration monitoring, cross-venue alpha hunting (spread analysis). |
| **Market makers** | Liquidity depth analysis, spread monitoring, oracle freshness checks. |

---

## 5. Public Demand Signal

### 5.1 Aave Governance Forum — December 1, 2026
Aave governance forum post proposes **position tracking and alerts** functionality — indicating market demand for this type of service.

### 5.2 Community Discussion
- Users actively discuss **health-factor alerts** across DeFi forums and social channels.
- **Competitive assessment**: Existing free competitors already offer generic alerts.
- **Conclusion**: A generic alert feature alone is a **weak paid offering**. Differentiation is essential.

### 5.3 Differentiation Strategy
To compete effectively, Aegis must differentiate on:
1. **Reliability** — uptime, data accuracy, and scanner consistency.
2. **Multi-wallet reporting** — unique capability beyond single-wallet tools.
3. **Alert quality** — fewer false positives, actionable thresholds.
4. **Transparent data freshness** — clear visibility into how fresh on-chain data is.

---

## 6. Pricing Hypotheses (Post-MVP, Subject to Market Validation)

> **These are hypotheses, not confirmed pricing. Validate with pilot customers before committing.**

| Tier | Price | Target |
|---|---|---|
| **Individual** | $19/month | DeFi borrowers, solo traders |
| **Team** | $79/month | Small DAOs, small fund teams |
| **Treasury** | $199/month | DAO treasuries, institutional-grade monitoring |

---

## 7. Acquisition Strategy

### 7.1 Free (Organic) Channels
- **Aave governance forum** — publish technical posts and updates.
- **Relevant DeFi forums and Reddit** — share open reports and insights.
- **Open technical reports** — publish scanner methodology, data quality reports.
- **Direct opt-in pilot conversations** — engage interested users one-on-one.

### 7.2 What We Will NOT Do
- **No paid ads.**
- **No new paid subscription channels** at this stage.

---

## 8. Go / No-Go Gates (Before Charging Customers)

The following conditions must be met before Aegis can launch a paid tier:

| # | Gate | Status |
|---|---|---|
| 1 | **Persistent database** — SQL migration wired to runtime; data survives restarts. | ❌ Not done |
| 2 | **Remove demo auth** — Hardcoded passwords and shared 2FA bypass codes removed. | ❌ Not done |
| 3 | **Remove seed data** — Dashboard no longer displays demo data as production. | ❌ Not done |
| 4 | **Scheduled scanner** — Scanner runs automatically (not manual `npm run scan` only). | ❌ Not done |
| 5 | **Verified chain data** — Scanner results validated against on-chain data. | ❌ Not done |
| 6 | **Freshness heartbeat** — Oracle/RPC freshness monitoring operational. | ❌ Not done |
| 7 | **Alert delivery** — Notification system functional and tested. | ❌ Not done |
| 8 | **Tenant isolation** — Multi-tenant data separation in place. | ❌ Not done |
| 9 | **Complete tests** — Full test suite passing (unit, integration, E2E). | ❌ Not done |
| 10 | **Subscription billing** — Stripe (or equivalent) billing and cancellation flow. | ❌ Not done |
| 11 | **Design partners** — At least **3** design partners committed before charging. | ❌ Not done |

---

## 9. Non-Goals (Out of Scope for MVP)

- Automated trading execution.
- Custody of user funds.
- On-chain transaction signing.
- Multi-chain expansion beyond Arbitrum (at this stage).

---

## 10. Document Metadata

| Field | Value |
|---|---|
| **Author** | imaraonecbo |
| **Created** | 2026-12-01 |
| **Branch** | `read-only-risk-product-hardening` |
| **Repository** | `imaraonecbo/new-aegis` |
| **Status** | Draft — evidence-based plan, not a feature catalogue |

---

*This document is a living plan. Update it as market validation and engineering progress occur.*
