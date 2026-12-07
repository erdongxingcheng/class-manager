# 班级事务管理系统（class-manager）

《智能软件工程》实验二 —— 基于 Flask + SQLite + 原生 JavaScript 的班级事务管理系统。
前后端分离三层结构，后端提供 42 个 RESTful 接口，前端单页应用通过 `fetch` 异步调用。

## 技术栈

| 层次 | 选型 |
|---|---|
| 后端 | Python 3.8+ / Flask 3.x |
| 数据库 | SQLite 3（文件型，WAL 未启用，`PRAGMA foreign_keys = ON`） |
| 前端 | 原生 HTML5 + CSS3 + ES6（无框架、无构建步骤） |
| 密码存储 | PBKDF2-HMAC-SHA256，60000 轮迭代 + 16 字节随机盐 |
| 会话 | Flask `session`（签名 Cookie） |

## 快速开始

```bash
python -m venv venv
venv\Scripts\activate          # Windows
pip install flask
python app.py
```

Windows 下也可直接双击 `start.bat`，脚本会自动优先使用项目内 `venv`。

启动后访问：

| 页面 | 地址 |
|---|---|
| 管理端（单页应用） | http://127.0.0.1:8000/ |
| 家长查询页 | http://127.0.0.1:8000/query |
| 健康检查 | http://127.0.0.1:8000/api/ping |

首次启动会自动创建数据库 `data.db` 并初始化：

- 默认管理员：`admin` / `admin123`（**部署后请立即修改**）

## 目录结构

```
class-manager/
├── app.py                 # 后端全部逻辑：建表、鉴权、42 个 /api 路由
├── start.bat              # Windows 一键启动脚本
├── static/
│   ├── index.html         # 管理端入口（仅 <div id="app">）
│   ├── query.html         # 家长查询页
│   ├── app.js             # 前端全部渲染与交互逻辑
│   ├── style.css          # 样式
│   └── vendor/
│       └── xlsx.full.min.js   # 导出 Excel 用的 SheetJS
└── data.db                # 运行时自动生成（已在 .gitignore 中忽略）
```

## 数据模型（11 张表）

`users` 用户 · `classes` 班级 · `teacher_class` 任课关联 · `students` 学生 ·
`transfers` 异动记录 · `snapshots` 快照 · `logs` 操作日志 · `custom_fields` 自定义字段 ·
`exams` 考试 · `scores` 成绩 · `attendance` 考勤

关系要点：

- `classes.head_teacher_id → users.id`，一个班主任带多个班（1:N，外键放在"多"侧）
- `teacher_class` 是教师与班级多对多桥接表，`UNIQUE(teacher_id, class_id, subject)`
- `scores` 对 `(exam_id, student_id, subject)` 建唯一约束，避免同一考试同一科目重复录入
- `attendance` 对 `(student_id, date, period)` 建唯一约束，天然幂等

## 接口约定

所有接口以 `/api/` 开头，统一响应体：

```json
{ "ok": true,  "msg": "", "data": ... }
{ "ok": false, "msg": "错误原因", "data": null }
```

状态码：`200` 成功 / `400` 参数校验失败 / `401` 未登录 / `403` 无权限 / `404` 资源不存在。

URI 表示资源，HTTP 方法表示操作（GET 查、POST 增、PUT 改、DELETE 删），符合 RESTful 风格。

## 权限模型

不只是"角色级"权限，而是**数据行级**：

- `admin`：全局可见
- `head_teacher`：仅本人担任班主任的班级
- `teacher`：仅 `teacher_class` 中登记的任教班级

由 `accessible_class_ids()` / `can_access_class()` / `can_manage_class()` 统一收敛判断，
避免在每个接口里散落 if 判断而漏掉某一处。

学生身份证、手机号、家庭住址、家长电话四个字段（`SENSITIVE_FIELDS`）对非管理员脱敏返回。

## 实验报告

实验报告（含 E-R 图、接口清单、联调截图与问题排查记录）未随仓库提交。

## 作者

qiqi-0816