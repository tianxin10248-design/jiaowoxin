# 校园版学校统一登录配置

本文对应登录需求 v0.5 的 L-02 至 L-04、S-01、S-02 和 A-01。当前实现选择 OIDC 授权码流程。测试使用合成身份、内存签名密钥和模拟校方响应，尚未接入学校真实认证。以下字段是项目组建议的对接约定，仍需信息办核实。

## 接入前准备

先请信息办登记统一入口主机的登录、退出回调，确认应用仅申请 `openid` 范围即可取得稳定的 `sub`、对应域资格及必要认证证据。要求校方支持授权码、PKCE S256、`client_secret_basic` 和 RS256。登录时不向学校传递姓名、学号、档案或返回页面内容。

应用的集中认证入口负责生成并绑定一次性 `state`、`nonce`、PKCE 验证器、浏览器和账号域。在服务端消费 `state` 后才可调用适配器兑换授权码。令牌仅用于本次验证，业务层只接收稳定标识、资格和认证证据。反向代理、应用和监控均应禁止记录回调查询参数、认证请求体、响应体与凭据。

## 部署参数

由部署环境提供下表中带 `JWX_OIDC_` 前缀的变量。机密值由服务端密钥管理工具注入，勿写入前端、Git 或命令历史。所有端点固定为预先核准的 HTTPS 地址，不含用户信息、查询参数或片段。不接受浏览器提供的认证主机。

| 环境变量 | 要求 |
| --- | --- |
| `JWX_OIDC_ISSUER` | 必填，与签名令牌的 `iss` 完全一致，保留原有路径和尾斜杠 |
| `JWX_OIDC_CLIENT_ID`、`JWX_OIDC_CLIENT_SECRET` | 必填，集中入口的机密客户端凭据 |
| `JWX_OIDC_AUTHORIZATION_ENDPOINT`、`JWX_OIDC_TOKEN_ENDPOINT`、`JWX_OIDC_JWKS_URI` | 必填，分别为校方授权端点、令牌端点、公钥集地址 |
| `JWX_OIDC_REDIRECT_URI` | 必填，登记为 `https://<入口域>/auth/callback` |
| `JWX_OIDC_CAN_FORCE` | 仅当校方联测确认支持强制重验时设为 `1`。其余值不启用该能力 |
| `JWX_OIDC_END_SESSION_ENDPOINT`、`JWX_OIDC_POST_LOGOUT_REDIRECT_URI` | 启用校方单点登出时成对设置。后者登记为 `https://<入口域>/auth/signed-out` |
| `JWX_OIDC_STUDENT_CLAIM`、`JWX_OIDC_ADMIN_CLAIM` | 默认分别读取 `student_active`、`staff_active`。必须是签名令牌中的 JSON 布尔值，缺失或类型不对均拒绝 |
| `JWX_OIDC_STUDENT_UNTIL`、`JWX_OIDC_ADMIN_UNTIL` | 默认读取 `student_until`、`staff_until`。使用 Unix 秒整数，缺失或 0 表示校方未提供已知截止时间，仍受本地会话和权限期限约束 |
| `JWX_OIDC_MFA_ACR` | 仅填写校方保证完成多因素认证的准确 `acr` 值。留空或不匹配时适配器不确认后台 MFA。后台仍须有效授权 |
| `JWX_OIDC_REBOUND_CLAIM` | 校方签发的独立重绑完成时间字段名，值为 Unix 秒整数。仅在本次强制认证期间、MFA 已核实时接受。无证据时不确认后台恢复 |

核实校方允许只传 `client_id`、已登记的回跳和一次性 `state` 发起登出。此实现不保存或发送 `id_token_hint`。若学校要求提供 ID 令牌或无法证明登出完成，不能把普通页面跳转作为校方已退出的证明。

## 适配器验收

在仓库根目录运行 `.venv/bin/python -m unittest test_campus_oidc -v`。测试不访问校方或外网。联调时还要用测试账号验证跨主机重放、共用电脑标记、后台 MFA、撤权和强制重验。特别要核对服务器校时。一般签发、到期验证允许 30 秒时钟偏差，强制重验时另要求已验签 `auth_time` 不早于本次认证请求的起点。

协议与实现参考 [OpenID Connect Core 1.0](https://openid.net/specs/openid-connect-core-1_0.html#IDTokenValidation)、[RP-Initiated Logout 1.0](https://openid.net/specs/openid-connect-rpinitiated-1_0.html#RPLogout)、[RFC 9700](https://www.rfc-editor.org/rfc/rfc9700.html#section-2.1) 和 [PyJWT 解码参数](https://pyjwt.readthedocs.io/en/stable/api.html#jwt.decode)。
