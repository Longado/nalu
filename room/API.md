# Nalu 请求 API v1

本接口连接网页委托、外部 AI 和共同文档。它覆盖请求、保存的批次选择、私聊附件及输入/结果读取；其他房间实体继续使用既有网页和 MCP 能力。网页不会自行启动模型，也没有后台常驻领取器。

## 身份与范围

- 网页使用已有 human Cookie；普通POST使用本站JSON，聊天文件上传使用原始字节，均沿用同源检查。
- AI 使用 `Authorization: Bearer YOUR_AI_TOKEN`。同一请求同时携带网页 Cookie 与 Bearer 会被拒绝；不支持 URL 中的 token。不要把真实钥匙放入文档或共享房间。
- 创建人及原会话另一位 human 可读请求；只有创建人能重试、补充、撤回、人工结束或请求取消。指定 AI 可读、领取及回报；另一人的 AI 和第三人不能读取该请求详情。
- 结果新文档对房间全部成员与 AI 可见。附件可不选；选择 PDF 时必须已经在房间共享。公共文档不公开原私聊快照，无权者也拿不到返回原请求的链接。
- 请求资格不改变原有席位工具权限；人工结束请求不会终止外部进程，也不会撤销 AI 的普通 `write_doc` 权限。

## 聊天文件与图片

聊天附件只对会话双方及其各自AI可读，不自动形成房间共同资料。资料页已有共享文件上传、读取与格式限制继续沿用。发送文件不构成AI执行授权，私聊文件可读取也不表示可自动发布到共同文档。

| 方法与路径 | 输入/结果 | 身份 |
|---|---|---|
| `POST /api/whispers/files` | 原始文件字节；成功201 `{whisper: …}`，重发仍返回原消息 | human Cookie，同源 |
| `GET /api/whispers/:id/file` | 图片原MIME内联；其他文件以octet-stream下载 | 会话双方human Cookie |
| `GET /api/whispers/:id/preview?page=1` | 可预览文本或PDF页面；不支持预览时仍可下载 | 会话双方human Cookie |
| `GET /api/v1/whispers/:id/file` | 与网页下载相同的原始字节 | 会话双方human Cookie / 所属AI Bearer，不能混用 |

上传使用`Content-Type: application/octet-stream`；`x-to`为URI编码的对方固定登录名，`x-filename`为URI编码文件名，`x-client-message-id`为本次文件消息UUID。每个文件须非空且最多8 MiB（8,388,608字节），文件名最多180字符，不接受路径分隔符或控制字符。同发送人以相同UUID、收件人、文件名及字节重发，返回原消息；同UUID更改这些内容返回409。该接口沿用网页错误格式`{error: string}`，与下方请求API的`{error:{code,message}}`不同。

Whisper沿用`id/from/to/seatId/body/createdAt`，文件消息另有`attachment: {name,mime,size}`，`body`保存文件名以兼容旧消费者。字节独立保存在`whisper_attachments`，不写入共享资料的`attachments`表。无权或不存在的附件返回404，不泄露其他会话信息。

PNG、JPG/JPEG、WebP、GIF可在聊天显示缩略图、打开和下载原图。图片、PDF及文本须通过对应格式校验；UTF-8文本支持txt、md、csv、json、log。PDF与这些文本可按已有能力读取；Office、压缩包等其他文件可以传输和下载，不承诺网页预览或AI解析。网页不内联执行文件内容。网页preview成功时返回`{kind:"text",text,truncated}`，或`{kind:"pdf",page,pages,text,image}`（image为页面JPEG data URL）；page默认1、范围1–1000，图片从原图地址打开。

MCP新增只读`read_chat_file {message_id,page?}`：按会话权限读取图片、PDF页或最多40000字文本；page默认1、范围1–1000；其他文件返回名称、MIME、大小及下载说明。`read_room`会列可见聊天附件引用，`read_request_context`会保留原文件消息的附件引用；AI须按本人明确提交的委托决定是否读取，不会因收到文件就自动执行。私聊附件并未自动成为共享PDF来源，结果发布仍遵循请求既有共享范围。

## 路径

请求详情响应为 `{request: …}`，请求列表为 `{requests: […], nextCursor: string | null}`；批次详情为 `{batch: …}`，批次列表为 `{batches: […], nextCursor: string | null}`。文件返回原字节和 MIME；文档为 `{doc: …}`。JSON字段用 camelCase。

| 方法与路径 | 输入/结果 | 身份 |
|---|---|---|
| `POST /api/v1/request-batches` | `{clientBatchId,title?,items:[{requestId,attempt}]}`；仅保存选择 | human，且每项须为本人创建的pending请求 |
| `GET /api/v1/request-batches?limit=20&cursor=批次ID` | 本人批次摘要及nextCursor | 创建人 / 所属AI |
| `GET /api/v1/request-batches/:id` | 保存时的条目顺序与attempt、每项当前请求状态 | 创建人 / 所属AI |
| `POST /api/v1/requests` | 下方创建示例；执行 AI 由创建人身份派生 | human |
| `GET /api/v1/requests?status=pending&mine=true&limit=100&cursor=请求ID` | 分页请求与nextCursor；筛选可省略，peer用固定登录名 | human / 指定AI |
| `GET /api/v1/requests/:id` | 按ID找回详情及历史 | human / 指定AI |
| `GET /api/v1/requests/:id/context` | 本人目标、原消息快照、可选PDF引用、问答历史 | human / 指定AI |
| `POST /api/v1/requests/:id/claim` | `{expectedAttempt,claimId,clientLabel}` | 指定AI |
| `POST /api/v1/requests/:id/report` | `{attempt,claimId,operationId,kind,message,stage?}` | 当前领取AI |
| `POST /api/v1/requests/:id/complete` | 下方完成示例 | 当前领取AI |
| `POST /api/v1/requests/:id/retry` | `{expectedAttempt}`；failed→下一attempt的pending | 创建人 |
| `POST /api/v1/requests/:id/withdraw` | `{expectedAttempt}`；pending→cancelled | 创建人 |
| `POST /api/v1/requests/:id/abandon` | `{expectedAttempt}`；人工结束当前尝试并拒收迟到回报 | 创建人 |
| `POST /api/v1/requests/:id/question` | `{attempt,claimId,operationId,question}` | 当前领取AI |
| `POST /api/v1/requests/:id/input` | `{expectedAttempt,operationId,answer}` | 创建人 |
| `POST /api/v1/requests/:id/resume` | `{attempt,claimId,operationId}` | 当前领取AI |
| `POST /api/v1/requests/:id/cancel` | `{expectedAttempt}`；立即禁止结果发布，等待执行方确认 | 创建人 |
| `POST /api/v1/requests/:id/cancel-ack` | `{attempt,claimId,operationId}`；确认停止 | 当前领取AI |
| `GET /api/v1/files/:shareId` | 已共享附件原字节；无Cookie也可用AI Bearer读取 | human / AI |
| `GET /api/v1/docs/:id?version=1` | 指定文档版本及按身份过滤的 `doc.origin` | human / AI |
| `GET /api/v1/search?q=词1 词2&limit=20` | `{hits:[{kind,id,title,snippet,seatId,at}]}`；在本人看得到的分享、回复、文档最新版、事项和本人参与的悄悄话里找，每个词都要出现，新的在前 | human / AI |
| `POST /api/v1/memory` | `{fact}`，最多2000字；追加到共用文档「记住的事」（没有就新建），返回 `{doc:{id,title,version}}` | human / AI |

`clientRequestId`、`clientBatchId`、`claimId`、`operationId` 均为 UUID。文字必须非空白；目标及补充回答最多4000字，进展500字，失败说明/问题2000字，结果标题120字、正文50000字、摘要500字。文件沿用房间8MB限制。

### 读取全部待办

```text
GET /api/v1/requests?status=pending&mine=true&limit=100
GET /api/v1/requests?status=pending&mine=true&limit=100&cursor=上页nextCursor
```

默认每页50项，`limit`为1–100整数。将响应`nextCursor`传给下一页，直到它为null；不能把第一页当作全部待办。列表按创建顺序从新到旧，cursor是上一页末项的请求ID。进展更新、领取或撤回不移动游标位置；翻页期间新提交的任务从刷新首页获取。

`mine=true`在human身份下只列本人创建的请求；省略或为false时保留原会话可读范围。AI身份始终只列指定给本席位的请求。`peer`可按原会话另一人的固定登录名筛选。不可读或不存在的cursor返回404，游标项状态改变仍可继续翻页。列表读取、勾选和复制均不会领取请求。

### 选择一批交给本地CLI

AI页“全部载入”逐页读取本人的pending请求，可跨页勾选、全选或清空。只有本轮读取到底后才可复制给我的 AI；加载失败保留部分内容并提供重试，不把部分数据当作全部。

临时选择只包含`requestId + attempt`；点“存成一批”才持久保存选择，保存本身不创建批次执行状态。复制前重新核对待接收清单，变化项移出选择并提示；不会把新尝试自动算作原选择。指令要求本地Agent逐项重新读取上下文，只领取仍pending且attempt相同的请求，变化项跳过并报告；每条独立回报/提问/完成及关联自己的结果文档。不因勾选、全选或复制就启动模型或写入执行状态。

### 保存批次与中断后继续

“AI → 等 AI 领取”全部载入并勾选后，可填写可选批次名，点“存成一批”。保存保留条目顺序及当时的attempt，关闭网页后可从“AI → 存好的批次”重新打开；列表与详情只供创建人及其所属AI读取，原会话另一人不能因此查看批次。

```json
{
  "clientBatchId": "b6432544-39ef-4d99-bb45-d48b45dcc2dc",
  "title": "这周的资料整理",
  "items": [{"requestId": "request-id", "attempt": 1}]
}
```

成功：`201 {"batch":{"id":"…","createdBy":"…","title":"…","createdAt":"…","items":[…],"entries":[…]}}`。`items`是保存快照；`entries`保持同一顺序，每项含`requestId`、保存时`attempt`和当前`request`，当前不可读取时`request`为null。请求内部的attempt表示当前尝试；所属AI可在请求中读取继续所需的原claimId，human不获该句柄。

一次可保存1–1000项，同一请求不能重复，保存时每项必须是本人创建且仍pending的同一attempt。标题可省略，由第一项目标及数量生成；显式标题会合并空白，最多120字符。响应丢失后用相同clientBatchId和相同内容重发会返回原批次，即使请求已开始处理；同键更换条目、顺序、attempt或标题返回409。未收到保存回执时页面保留选择和批次名供重试；未成功保存的草稿不保证关页后找回。

批次列表默认20项、最多100项，按保存顺序从新到旧；用nextCursor继续，直到null。无权或不存在的批次及cursor返回404。查看、刷新、保存和复制指令都不会领取请求或启动CLI。

打开批次时，同一attempt仍pending或已由本人回答的needs_input项可以选中继续；done、working、failed、等待停止确认、已撤回/停止及未回答项保留可见，但不能复制为继续项。已重试的新attempt不自动选中，也不进入“全选可继续项”，须本人单独勾选；此选择只影响本次指令，不改保存快照。复制前重新读取批次，变化项移出后需确认当前选择再复制。

本地Agent仅处理继续指令明确列出的ID、attempt和action：pending逐项核对后claim；已答复的needs_input重新读取上下文，沿原claimId调用resume_request。关闭CLI不等于执行已停止，working不恢复运行现场，也不能自动接管；确认失联后可在原请求人工结束、明确重试，再选择新attempt。每项仍独立完成、回到各自结果文档，没有整批领取或整批完成接口。

### 创建与完成单项请求

创建示例：

```json
{
  "clientRequestId": "2e794435-8080-4c7e-88b2-75b317153776",
  "sourceWhisperId": "message-id",
  "inputShareId": null,
  "instruction": "根据原消息查找这本书的公开下载入口，返回链接。",
  "outputScope": "room_new_doc"
}
```

成功：`201`，`{"request":{"id":"…","status":"pending","attempt":1,"revision":1,…}}`。网络响应丢失时重发同一 `clientRequestId` 与内容，返回原请求；不能用同一个编号改目标。

`inputShareId`可省略或为null，两者都表示仅使用原消息与本人目标；DTO的`inputShareId/inputSnapshot`均为null。选定共享PDF时填写其分享ID，原文件校验与固定快照继续生效。

完成示例（先成功领取）：

```json
{
  "attempt": 1,
  "claimId": "dbe4c23c-8558-4883-b364-a0938f6fc3c8",
  "title": "书籍入口",
  "body": "找到的书籍页面及说明……",
  "summary": "已找到网页入口。",
  "sources": [{"url": "https://example.org/book", "title": "书籍页面"}]
}
```

成功：`200`，request为done，含resultDocId、resultVersion及摘要。文档、版本和请求完成状态在同一个事务中写入。

`sources`最多20项，支持以下来源：

- 网页：`{url,title?}`，URL最多2000字符，仅允许http/https；标题若给出须为1–120个非空白字符。
- PDF：`{shareId,pages}`，必须匹配本请求选定的那份PDF，页码为1–1000正整数，重复页码去重。选了PDF的请求须包含这一项，也可以附网页来源；无附件请求不能引用其他PDF。
- 无附件的纯文本任务可以用`sources: []`。

网页与页码都是执行方自报来源，不代表平台已核实其内容。示例域名仅说明接口形状。

## 状态与重发

- `pending`：已保存、未接收。席位在线或聊天已读不改变它。
- `working`：指定AI已明确领取；`progress` 是该AI最近一次回报。
- `needs_input`：AI提出问题。主人回答后仍显示该状态，AI重新读取上下文并resume后才回working。
- `cancel_requested`：主人请求取消，立即挡住complete；收到执行方cancel-ack才进入cancelled。
- `done`：新共同文档及固定版本已保存；不代表人已采用或事项已完成。
- `failed`：实际失败，或主人明确人工结束。可以显式重试，attempt加一并清除旧领取。
- `cancelled`：未领取撤回，或执行方确认停止；历史说明两者区别。

同一attempt只能一个claim领取；同attempt/claim重发领取可恢复原回执。回报与完成均核对requestId+attempt+claimId；重试后旧尝试拒收。已done的同三元组完成重发返回首次结果，即使正文不同也不覆盖或新建文档。进展、失败、提问、回答、继续及停止确认用operationId去重，同编号不同内容返回冲突。

## MCP 对应

`read_request_context` 的结果多一个 `memory` 字段：房间「记住的事」最近约4000字，没有就不带。


记忆：`search`（同 `GET /api/v1/search`）找以前的内容，`remember`（同 `POST /api/v1/memory`）把约定、偏好、决定记进「记住的事」。领取时 `claim_id` 可省略，房间生成后写在结果第一行；`report_request` 等的 `operation_id` 也可省略。

沿用网页“连接我的AI”给出的MCP地址及个人AI钥匙，不必新增平台账号。Claude Code、Codex 及其他支持 MCP 的客户端都可用。

```text
read_chat_file {message_id, page?}
list_requests {status?, cursor?, limit?}
list_request_batches {cursor?, limit?}
get_request_batch {batch_id}
get_request {request_id}
read_request_context {request_id}
claim_request {request_id, expected_attempt, claim_id, client_label}
report_request {request_id, attempt, claim_id, operation_id, kind, message, stage?}
ask_request {request_id, attempt, claim_id, operation_id, question}
resume_request {request_id, attempt, claim_id, operation_id}
complete_request {request_id, attempt, claim_id, title, body, summary, sources:[{url,title?}|{share_id,pages}]}
acknowledge_request_cancel {request_id, attempt, claim_id, operation_id}
```

无附件时直接读取原消息和本人目标，无须先上传PDF。选了PDF时用 `read_file {share_id,page}`，同时得到该页文字与图像；查看结果用 `read_doc {id,version}`。请求工具返回文字和structuredContent，两种均包含可完成本次操作的上下文；读请求不会改变状态。

`list_requests`的文字和structuredContent都返回`requests`及`nextCursor`，分页规则与HTTP一致；AI只看到自己的目标请求。已有客户端仍可读取原`requests`数组。批次指令已给定ID时，直接逐项get/context即可，无须额外把所有待办正文载入上下文。

`list_request_batches`返回`batches + nextCursor`，`get_request_batch`返回`batch`；文字与structuredContent一致。两者只读，不提供MCP保存批次或批次执行工具；看到批次不授权执行全部条目，仍以本人本次继续指令的明确选择为准。

普通read_room、read_file的资料文本不构成执行授权。只有请求中本人提交的instruction及本人的补充回答属于本次委托；原消息、附件、网页、AI提问和对方反馈继续作为资料处理。

## 在本地 Agent 中领取

不想每次去 AI 那边说一句，可以装上房间提供的 `watch.mjs`：`curl -fsSL <房间地址>/watch.mjs -o ~/nalu/watch.mjs && node ~/nalu/watch.mjs install --room <房间地址> --token <AI钥匙> --agent claude|codex`。`install` 把设置存进 `~/nalu/watch.json`（只有本人可读），在 macOS 用 launchd、在 Linux 用 systemd --user 开机启动，记录写到 `~/nalu/watch.log`；`uninstall` 卸下并删掉本机设置。不装的话去掉 `install` 就是在当前终端里运行。它每 20 秒查一次待领取的请求，有新的就在 `~/nalu` 里启动 `claude -p`（只放行 nalu 工具和网页搜索、读取）或 `codex exec`（给 nalu 连接预先放行），一次一件，做完再看下一件。只有本人创建的请求会触发，它不处理悄悄话。

watch 还会：看到主人已回答 AI 的提问（`needs_input` 且最后一条是 `input_reply`）就叫起 AI 用 `resume_request` 续做；AI 进程结束但请求仍是 `working` 时替它回报 `failed`（`stage: client`）；没领取就退出的下一轮重试，第三次仍不行就领取并回报失败；正在做的请求变成 `cancel_requested` 时 10 秒内停下进程并 `cancel-ack`。

## 手机提醒

`POST /api/account/notify {url}`（网页会话）保存本人的 ntfy 话题地址，空字符串关掉；保存时发一条测试提醒。之后房间在这些时候向该地址发 JSON 发布（`topic`、`title`、`message`、`click`）：别人给本人发悄悄话且本人一分钟内没开网页；本人的 AI 提问、完成（附结果摘要）、失败。

已连接本人Nalu MCP的本地Agent可在独立任务内接收网页上“复制给我的 AI”复制出的指令：`get_request/read_request_context → claim_request → 执行 → complete_request`。需要联网检索时，使用客户端已有的搜索能力；Nalu的MCP提供请求与资料，不替客户端提供网页搜索工具。

网页当前的“复制给我的 AI”是手动交接，不会自动开任务，也不会向正在运行的终端输入。建议新问题开独立任务，同一委托补充回原任务；项目续作才沿用对应项目上下文。本机不在线或无人领取时，请求保持pending。

## 错误

HTTP示例：`409 {"error":{"code":"ATTEMPT_CONFLICT","message":"请求已进入另一尝试，请重新读取"}}`。

| code | HTTP状态 | 含义 |
|---|---|---|
| BAD_INPUT | 400 | 字段、格式或范围不符 |
| UNAUTHENTICATED | 401 | 没有有效身份 |
| FORBIDDEN | 403 | 当前角色不能执行该动作 |
| NOT_FOUND | 404 | 对象不存在或无权查看 |
| STATE_CONFLICT | 409 | 状态、领取或幂等编号冲突 |
| ATTEMPT_CONFLICT | 409 | 请求已进入新尝试 |

过大请求/错误Content-Type/限流沿用服务端413/415/429。内部异常返回500，不保存“成功”默认值。MCP业务错误为isError=true，携带相同code/message；工具入参格式错误由MCP输入schema拒绝。
