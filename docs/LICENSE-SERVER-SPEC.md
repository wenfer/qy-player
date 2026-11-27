# 多产品通用激活授权中心（Licensing Hub）立项需求与接口规格书（v2.0）

本文档定义一套**与具体客户端完全解耦**的通用软件激活授权中心，可同时管理 **QY Player** 及后续开发的多款桌面/独立软件。客户端（QY Player `src/shared/license.ts` 与 `src/main/modules/license/*`）已按本协议实现。

---

## 1. 业务定位与解耦原则

- **多产品隔离**：通过 `products` 表统一托管多款软件。每款软件拥有独立的 `product_id`（如 `qy-player`）、独立激活码前缀（如 `QYP` / `MTX`）、独立的 **Ed25519 密钥对** 以及独立的默认设备数/有效期策略。
- **策略由配置驱动**：服务端**零业务功能硬编码**。例如 QY Player 配置 `default_max_devices = 6`、永久买断（`exp: null`）；其他工具可配 `2` 台设备 + `365` 天订阅或按 `features` 区分权益，全部通过 `products` 与 `product_skus` 表配置。
- **双通道激活**：
  - **在线激活**：客户端携带 `productId + licenseKey + machineId`，服务端用对应产品私钥签发凭证。
  - **离线激活**：内网或无网机器在通用网页自助门户输入「激活码 + 短机器码」，服务端自动识别归属产品、扣减 1 个席位并下载 `.lic` 离线凭证。
- **用户体验红线**：客户端日常启动仅做本地 Ed25519 验签，联网时每 7 天后台静默软检查；断网、服务端维护或超时**绝不锁死已激活用户**。

---

## 2. 核心密码学协议（与客户端严格对齐）

### 2.1 按产品隔离的 Ed25519 密钥对
- 算法：**Ed25519**（Node.js / Go / Rust / Cloudflare Workers 均原生支持）。
- **私钥**（PKCS#8 PEM）：按产品分别生成，使用服务端主密钥（KEK / KMS）加密保存在 `products.private_key_enc`，永不下发。
- **公钥**（SPKI PEM）：仅将对应产品的公钥编入对应客户端（例如 QY Player 放在 `src/main/modules/license/verifier.ts`）。即使某款产品密钥泄露或需要轮换，完全不影响其他产品。

### 2.2 通用凭证格式（Token）
```text
lic1.<base64url(JSON payload)>.<base64url(Ed25519 signature)>
```
- **签名原文**：严格为 ASCII 字符串 `lic1.<base64url(JSON payload)>`（前两段含中间的 `.`）。
- **Base64url 规范**：RFC 4648 URL-safe 无填充（无 `+`、`/`、`=`）。

### 2.3 Payload 字段定义
```json
{
  "v": 1,
  "pid": "qy-player",
  "lid": "lic_01J9X8K2M4",
  "keyHint": "QYP-****-8F2A",
  "plan": "pro",
  "features": [],
  "mid": "a3f98c1290b1e4d2",
  "iat": 1764200000,
  "exp": null,
  "maxDevices": 6
}
```

| 字段 | 类型 | 必填 | 说明 |
| :--- | :--- | :--- | :--- |
| `v` | `1` | 是 | 协议版本号，固定为 `1` |
| `pid` | `string` | 是 | 产品标识（如 `"qy-player"`）；客户端验签必须校验 `payload.pid === 本软件 ID` |
| `lid` | `string` | 是 | 授权记录唯一 ID（非激活码原文） |
| `keyHint` | `string` | 是 | 脱敏展示尾号（如 `QYP-****-8F2A`） |
| `plan` | `string` | 是 | 套餐档位（QY Player 当前认 `'pro'`，其他软件可自定义） |
| `features` | `string[]` | 否 | 可选细粒度权益列表，留空由客户端按 `plan` 解释 |
| `mid` | `string` | 是 | 客户端上报的 **16 位小写 hex** 机器指纹；空串 `""` 仅限内部不绑机测试码 |
| `iat` | `number` | 是 | 签发时间（Unix 秒） |
| `exp` | `number \| null` | 是 | 到期时间（Unix 秒）；`null` 表示永久买断 |
| `maxDevices` | `number` | 否 | 最大允许绑定设备数（QY Player 默认 `6`） |

### 2.4 机器码归一化规则
客户端展示短机器码格式为 `MID-XXXX-XXXX-XXXX-XXXX`（例如 `MID-A3F9-8C12-90B1-E4D2`）。
服务端离线门户接收后执行归一化：去空白转大写 → 去可选前缀 `MID-` → 剔除非 `[A-F0-9]` → 校验恰好 16 位 → 转小写写入 `payload.mid`。

---

## 3. 数据库 Schema（SQLite / D1 / PostgreSQL 通用）

```sql
-- 1. 产品主表（多软件复用的核心）
CREATE TABLE products (
  id                   TEXT PRIMARY KEY,        -- 如 'qy-player'、'my-tool-x'
  name                 TEXT NOT NULL,           -- 展示名，如 'QY Player'
  key_prefix           TEXT NOT NULL,           -- 激活码前缀，如 'QYP'、'MTX'
  default_max_devices  INTEGER NOT NULL DEFAULT 3, -- QY Player 配置为 6
  public_key_pem       TEXT NOT NULL,
  private_key_enc      TEXT NOT NULL,           -- KEK 加密后的 PKCS#8 PEM
  status               TEXT NOT NULL DEFAULT 'active',
  created_at           INTEGER NOT NULL,
  updated_at           INTEGER NOT NULL
);

-- 2. 商品 SKU 映射表（支付 Webhook 自动发码用）
CREATE TABLE product_skus (
  id             TEXT PRIMARY KEY,
  product_id     TEXT NOT NULL REFERENCES products(id),
  provider       TEXT NOT NULL,                 -- afdian | mbd | polar | wechat | alipay
  external_sku   TEXT NOT NULL,                 -- 支付平台商品 ID
  plan           TEXT NOT NULL DEFAULT 'pro',
  max_devices    INTEGER NOT NULL,              -- 如 6
  duration_days  INTEGER,                       -- NULL = 永久买断；正整数 = 有限期天数
  features_json  TEXT,                          -- 可选 JSON 数组
  UNIQUE(provider, external_sku)
);

-- 3. 激活码主表
CREATE TABLE licenses (
  id             TEXT PRIMARY KEY,              -- 例如 lic_01J9X8K2M4
  product_id     TEXT NOT NULL REFERENCES products(id),
  key_hash       TEXT NOT NULL UNIQUE,          -- HMAC-SHA256(pepper, normalized_key)
  key_hint       TEXT NOT NULL,                 -- 如 QYP-****-8F2A
  plan           TEXT NOT NULL DEFAULT 'pro',
  features_json  TEXT,                          -- 可选 JSON 数组
  max_devices    INTEGER NOT NULL DEFAULT 6,
  status         TEXT NOT NULL DEFAULT 'active',-- active | revoked
  expires_at     INTEGER,                       -- NULL 表示永久买断；否则 Unix 秒
  order_id       TEXT,
  buyer_email    TEXT,
  notes          TEXT,
  created_at     INTEGER NOT NULL,
  updated_at     INTEGER NOT NULL
);

-- 4. 设备激活绑定表
CREATE TABLE activations (
  id            TEXT PRIMARY KEY,
  license_id    TEXT NOT NULL REFERENCES licenses(id),
  machine_id    TEXT NOT NULL,                  -- 16 位小写 hex
  device_name   TEXT,
  platform      TEXT,                           -- linux | win32 | darwin
  app_version   TEXT,
  mode          TEXT NOT NULL DEFAULT 'online', -- online | offline
  activated_at  INTEGER NOT NULL,
  last_seen_at  INTEGER NOT NULL,
  revoked_at    INTEGER,                        -- 非空表示已解绑/踢出，释放席位
  UNIQUE(license_id, machine_id)
);

-- 5. 订单幂等表
CREATE TABLE orders (
  id                 TEXT PRIMARY KEY,
  product_id         TEXT NOT NULL REFERENCES products(id),
  provider           TEXT NOT NULL,
  external_order_id  TEXT NOT NULL,
  amount_cents       INTEGER NOT NULL,
  currency           TEXT NOT NULL DEFAULT 'CNY',
  buyer_email        TEXT,
  license_id         TEXT REFERENCES licenses(id),
  status             TEXT NOT NULL,             -- paid | refunded
  created_at         INTEGER NOT NULL,
  UNIQUE(provider, external_order_id)
);

-- 6. 审计日志表
CREATE TABLE audit_logs (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  product_id  TEXT,
  action      TEXT NOT NULL,                    -- activate | deactivate | offline_issue | revoke | webhook
  license_id  TEXT,
  machine_id  TEXT,
  ip_hash     TEXT,
  result_code TEXT NOT NULL,
  detail      TEXT,
  created_at  INTEGER NOT NULL
);
```

---

## 4. REST API 契约

### 4.1 统一错误响应体
```json
{
  "code": "MAX_DEVICES_REACHED",
  "message": "已达到设备激活上限（最多 6 台）",
  "maxDevices": 6
}
```

客户端已识别的错误码：
- `400` / `404` + `INVALID_KEY`：激活码无效
- `403` + `PRODUCT_MISMATCH`：激活码与请求的 `productId` 不匹配
- `403` + `LICENSE_REVOKED`：激活码已被停用或退款吊销
- `403` + `LICENSE_EXPIRED`：激活码已过期
- `409` + `MAX_DEVICES_REACHED`：设备数达到上限（附带 `maxDevices`）
- `429` + `RATE_LIMITED`：触发限流

### 4.2 客户端接口

#### 1) 在线激活：`POST /v1/license/activate`
- **请求体**：
```json
{
  "productId": "qy-player",
  "licenseKey": "QYP-XXXX-XXXX-XXXX",
  "machineId": "a3f98c1290b1e4d2",
  "deviceName": "Deepin-PC",
  "platform": "linux",
  "appVersion": "1.6.0"
}
```
- **逻辑**：
  1. 归一化 `licenseKey` 计算 `key_hash` 查 `licenses` 并关联 `products`。
  2. 校验 `license.product_id === productId`，不匹配返回 `403 PRODUCT_MISMATCH`。
  3. 校验 `status === 'active'` 及未过期（`expires_at === null || now <= expires_at`）。
  4. 查询有效绑定（`revoked_at IS NULL`）：
     - 同一 `machineId` 已激活：**幂等**更新 `last_seen_at / device_name / app_version` 并用该产品的私钥重签 `lic1...` Token；
     - 新设备或曾解绑设备：校验有效设备数 `< license.max_devices`（QY Player 为 `6`），超限返回 `409 MAX_DEVICES_REACHED`。
- **响应体 (`200 OK`)**：
```json
{
  "token": "lic1.eyJ2IjoxLC...",
  "maxDevices": 6
}
```

#### 2) 本机解绑：`POST /v1/license/deactivate`
- **请求体**：`{ "productId": "qy-player", "licenseId": "lic_01J9X8K2M4", "machineId": "a3f98c1290b1e4d2" }`
- **逻辑**：校验 `license_id` 属于 `productId` 后，将对应 `(license_id, machine_id)` 的 `revoked_at` 置为 `now`（幂等）。
- **响应体 (`200 OK`)**：`{ "deactivated": true }`

#### 3) 软状态检查：`GET /v1/license/status?productId=...&licenseId=...&machineId=...`
- **逻辑**：校验 `productId` 归属后，返回 `{ "status": "active" | "revoked" | "expired", "token"?: "lic1..." }`。

### 4.3 通用网页自助门户接口（跨所有产品共用）
- `POST /v1/portal/devices`：凭 `licenseKey` 自动识别所属产品，返回 `{ productName, maxDevices, devices: [...] }`。
- `POST /v1/portal/devices/revoke`：凭 `licenseKey + activationId` 踢掉旧设备释放席位。
- `POST /v1/portal/offline-activate`：输入 `licenseKey + machineCode (MID-...)`，自动查找所属产品、扣减 1 席位并用对应产品私钥签发 `lic1...` 凭证（支持复制与下载 `.lic`）。

### 4.4 多产品管理与支付发货接口
- `POST /v1/admin/products`：新增/管理软件产品（自动生成 Ed25519 密钥对、设置 `key_prefix` 与 `default_max_devices`）。
- `POST /v1/admin/licenses`：指定 `productId` 批量生成激活码（支持覆盖 `maxDevices`、`expiresAt`、`plan`、`features`、`notes`）。
- `POST /v1/admin/licenses/:id/revoke`：退款/滥用吊销。
- `POST /v1/webhook/payment/:provider`：通过 `product_skus` 路由到对应产品与套餐配置，按 `(provider, external_order_id)` 幂等发码与退款自动吊销。

---

## 5. 部署建议与联调方法

1. **轻量部署栈**：Cloudflare Workers + D1 + Turnstile（零运维）或 Node.js (Hono/Fastify) / Go + SQLite/PG + Caddy。
2. **双端联调**：
   - 使用 `scripts/license-keygen.mjs gen-keys` 为测试产品生成密钥对；
   - 客户端可通过环境变量 `QY_LICENSE_PUBLIC_KEY` 注入测试公钥、`QY_LICENSE_SERVER_URL` 指定本地服务端地址；
   - 用 `node scripts/license-keygen.mjs issue --pid qy-player --mid MID-...` 验证离线签发格式与服务端完全一致。
