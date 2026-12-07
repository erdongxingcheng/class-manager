/* 班级管理系统 前端 SPA */
(function () {
  const app = document.getElementById("app");
  const state = {
    user: null, page: "dashboard",
    classes: [], students: [], customFields: [],
    filter: { class_id: "", status: "", kw: "" },
    selected: new Set(),
    view: localStorage.getItem("roster_view") || "list",
  };

  const BASE_FIELDS = [
    { key: "student_no", label: "学号" }, { key: "name", label: "姓名" },
    { key: "gender", label: "性别" }, { key: "birth", label: "出生日期" },
    { key: "id_card", label: "身份证号" }, { key: "phone", label: "手机号" },
    { key: "address", label: "家庭住址" }, { key: "parent_name", label: "家长姓名" },
    { key: "parent_phone", label: "家长手机号" }, { key: "parent2_name", label: "家长2姓名" },
    { key: "parent2_phone", label: "家长2手机号" }, { key: "school_status", label: "学籍信息" },
    { key: "position", label: "班级职务" }, { key: "status", label: "状态" },
    { key: "transfer_dest", label: "转出去向" },
  ];
  const SENSITIVE = new Set(["id_card", "phone", "address", "parent_phone", "parent2_phone"]);
  const LIST_COLS = ["student_no", "name", "gender", "class_name", "status", "position", "parent_name", "parent_phone"];
  const STATUSES = ["在读", "请假", "休学", "转出", "毕业"];

  // ---------- 工具 ----------
  function esc(s) {
    return String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  }
  async function api(url, method = "GET", body) {
    const opt = { method, headers: { "Content-Type": "application/json" } };
    if (body !== undefined) opt.body = JSON.stringify(body);
    const res = await fetch(url, opt);
    if (res.status === 401 && state.user) { state.user = null; renderLogin(); throw new Error("未登录"); }
    return res.json();
  }
  function toast(msg, isErr) {
    const t = document.createElement("div");
    t.className = "toast" + (isErr ? " err" : "");
    t.textContent = msg;
    document.body.appendChild(t);
    setTimeout(() => t.remove(), 2600);
  }
  function modal(html, width) {
    closeModal();
    const mask = document.createElement("div");
    mask.className = "modal-mask"; mask.id = "modalMask";
    mask.innerHTML = `<div class="modal" style="${width ? "width:" + width + "px" : ""}">${html}</div>`;
    mask.addEventListener("click", (e) => { if (e.target === mask) closeModal(); });
    document.body.appendChild(mask);
  }
  function closeModal() { const m = document.getElementById("modalMask"); if (m) m.remove(); }
  window.closeModal = closeModal;
  function roleName(r) { return { admin: "管理员", head_teacher: "班主任", teacher: "任课教师" }[r] || r; }

  // ---------- 登录 ----------
  function renderLogin() {
    app.innerHTML = `
    <div class="login-wrap"><div class="login-card">
      <h1>班级管理系统</h1>
      <div class="sub">花名册 · 班级 · 家校互通</div>
      <div class="login-err" id="loginErr"></div>
      <input id="loginUser" placeholder="用户名" autocomplete="username">
      <input id="loginPass" type="password" placeholder="密码" autocomplete="current-password">
      <button onclick="doLogin()">登 录</button>
      <div class="login-tip">家长请走 <a href="/query">免登录查询入口</a>（凭查询码）</div>
    </div></div>`;
    document.getElementById("loginPass").addEventListener("keydown", (e) => { if (e.key === "Enter") doLogin(); });
  }
  window.doLogin = async function () {
    const username = document.getElementById("loginUser").value.trim();
    const password = document.getElementById("loginPass").value;
    const data = await api("/api/login", "POST", { username, password });
    if (!data.ok) { document.getElementById("loginErr").textContent = data.msg; return; }
    state.user = data.user;
    await boot();
  };

  // ---------- 框架 ----------
  const MENUS = [
    { key: "dashboard", label: "📊 统计概览" },
    { key: "roster", label: "👨‍🎓 花名册管理" },
    { key: "classes", label: "🏫 班级管理" },
    { key: "transfers", label: "🔀 调班记录" },
    { key: "snapshots", label: "📸 历史快照" },
    { key: "fields", label: "🧩 自定义字段", admin: true },
    { key: "logs", label: "📜 操作日志", admin: true },
    { key: "users", label: "👤 用户与权限", admin: true },
    { key: "grades", label: "📝 成绩管理" },
    { key: "attendance", label: "🗓 考勤管理" },
  ];

  async function boot() {
    const [cls, cf] = await Promise.all([api("/api/classes"), api("/api/custom-fields")]);
    state.classes = cls.classes || [];
    state.customFields = cf.fields || [];
    renderShell();
    await go(state.page === "dashboard" ? "dashboard" : state.page);
  }

  function renderShell() {
    const u = state.user;
    const menus = MENUS.filter((m) => !m.admin || u.role === "admin");
    app.innerHTML = `
    <div class="layout">
      <aside class="sidebar">
        <div class="brand">班级管理系统</div>
        <nav>${menus.map((m) => `<a href="javascript:void(0)" data-page="${m.key}" class="${m.soon ? "soon" : ""}" onclick="go('${m.key}')">${m.label}</a>`).join("")}</nav>
        <div class="who">
          <b>${esc(u.name)} · ${roleName(u.role)}</b>
          <button onclick="showChangePw()">改密码</button><button onclick="doLogout()">退出</button>
        </div>
      </aside>
      <main class="main" id="main"></main>
    </div>`;
  }
  function setActive(key) {
    document.querySelectorAll(".sidebar nav a").forEach((a) => a.classList.toggle("active", a.dataset.page === key));
  }
  window.go = async function (key) {
    const m = MENUS.find((x) => x.key === key);
    if (m && m.soon) { toast("该模块为二期规划，敬请期待"); return; }
    state.page = key; setActive(key);
    state.selected = new Set();
    const fn = { dashboard: pageDashboard, roster: pageRoster, classes: pageClasses, transfers: pageTransfers, snapshots: pageSnapshots, fields: pageFields, logs: pageLogs, users: pageUsers, grades: pageGrades, attendance: pageAttendance }[key];
    if (fn) await fn();
  };
  window.doLogout = async function () { await api("/api/logout", "POST"); state.user = null; renderLogin(); };
  window.showChangePw = function () {
    modal(`<h3>修改密码</h3>
      <div class="form-item"><label>原密码</label><input type="password" id="cpOld"></div>
      <div class="form-item" style="margin-top:10px"><label>新密码（至少6位）</label><input type="password" id="cpNew"></div>
      <div class="modal-foot"><button class="btn" onclick="closeModal()">取消</button><button class="btn primary" onclick="submitChangePw()">确定</button></div>`, 400);
  };
  window.submitChangePw = async function () {
    const d = await api("/api/change-password", "POST", { old: cpOld.value, new: cpNew.value });
    if (!d.ok) return toast(d.msg, true);
    closeModal(); toast("密码已修改");
  };

  // ---------- 统计概览 ----------
  async function pageDashboard() {
    const main = document.getElementById("main");
    main.innerHTML = `<h2 class="page-title">统计概览</h2><div class="page-desc">当前可见范围内的学生数据汇总</div><div id="dashBody">加载中...</div>`;
    const d = await api("/api/stats/overview");
    const s = d.stats;
    const male = (s.gender.find((g) => g.gender === "男") || {}).c || 0;
    const female = (s.gender.find((g) => g.gender === "女") || {}).c || 0;
    const maxCls = Math.max(1, ...s.by_class.map((c) => c.c));
    document.getElementById("dashBody").innerHTML = `
      <div class="stat-grid">
        <div class="stat-box"><div class="num">${s.total}</div><div class="lbl">学生总数</div></div>
        <div class="stat-box"><div class="num">${male} : ${female}</div><div class="lbl">男 : 女</div></div>
        <div class="stat-box"><div class="num">${s.contact_rate}%</div><div class="lbl">家长联系方式完整率</div></div>
        <div class="stat-box"><div class="num">${s.by_class.length}</div><div class="lbl">班级数量</div></div>
      </div>
      <div class="card" style="margin-top:18px"><h3 style="margin-bottom:14px">状态分布</h3>
        ${STATUSES.map((st) => {
          const c = (s.by_status.find((x) => x.status === st) || {}).c || 0;
          const pct = s.total ? Math.round((c * 100) / s.total) : 0;
          return `<div style="display:flex;align-items:center;gap:10px;margin-bottom:8px">
            <span style="width:50px">${st}</span>
            <div style="flex:1;background:#f1f5f9;border-radius:6px;height:18px"><div style="width:${pct}%;background:var(--primary);height:100%;border-radius:6px"></div></div>
            <span style="width:80px;text-align:right">${c} 人 (${pct}%)</span></div>`;
        }).join("")}
      </div>
      <div class="card"><h3 style="margin-bottom:14px">各班人数（在读+请假）</h3>
        ${s.by_class.length ? s.by_class.map((c) => `
          <div style="display:flex;align-items:center;gap:10px;margin-bottom:8px">
            <span style="width:140px">${esc((c.grade || "") + " " + c.name)}</span>
            <div style="flex:1;background:#f1f5f9;border-radius:6px;height:18px"><div style="width:${Math.round((c.c * 100) / maxCls)}%;background:var(--success);height:100%;border-radius:6px"></div></div>
            <span style="width:60px;text-align:right">${c} 人</span></div>`).join("") : '<div class="empty">暂无班级，请先到「班级管理」创建</div>'}
      </div>`;
  }

  // ---------- 花名册 ----------
  function classOptions(withAll, selected) {
    const act = state.classes.filter((c) => c.status === "active");
    return (withAll ? `<option value="">全部班级</option>` : `<option value="">请选择班级</option>`) +
      act.map((c) => `<option value="${c.id}" ${String(selected) === String(c.id) ? "selected" : ""}>${esc((c.grade || "") + " " + c.name)}</option>`).join("");
  }

  async function pageRoster() {
    const main = document.getElementById("main");
    const canEdit = state.user.role !== "teacher";
    main.innerHTML = `
      <h2 class="page-title">花名册管理</h2>
      <div class="page-desc">${state.user.role === "teacher" ? "您以任课教师身份查看，敏感信息已脱敏" : "支持 Excel 批量导入、调班、快照、导出与打印"}</div>
      <div class="card">
        <div class="toolbar no-print">
          <select id="fClass" onchange="reloadStudents()">${classOptions(true, state.filter.class_id)}</select>
          <select id="fStatus" onchange="reloadStudents()"><option value="">全部状态</option>${STATUSES.map((s) => `<option ${state.filter.status === s ? "selected" : ""}>${s}</option>`).join("")}</select>
          <input id="fKw" placeholder="搜索姓名/学号" value="${esc(state.filter.kw)}" onkeydown="if(event.key==='Enter')reloadStudents()">
          <button class="btn" onclick="reloadStudents()">查询</button>
          <button class="btn" onclick="toggleView()">${state.view === "list" ? "🗂 卡片视图" : "📋 列表视图"}</button>
          <span class="spacer"></span>
          ${canEdit ? `
          <button class="btn primary" onclick="showStudentForm()">+ 新增学生</button>
          <button class="btn" onclick="showImport()">📥 Excel导入</button>
          <button class="btn" onclick="showTransfer()">🔀 调班</button>
          <button class="btn danger" onclick="batchDelete()">🗑 批量删除</button>` : ""}
          <button class="btn" onclick="showExport()">📤 导出/打印</button>
          ${canEdit ? `<button class="btn success" onclick="showSnapshotCreate()">📸 生成快照</button>` : ""}
        </div>
        <div id="rosterBody">加载中...</div>
      </div>`;
    await reloadStudents();
  }

  window.toggleView = function () {
    state.view = state.view === "list" ? "card" : "list";
    localStorage.setItem("roster_view", state.view);
    pageRoster();
  };

  window.reloadStudents = async function () {
    state.filter.class_id = document.getElementById("fClass").value;
    state.filter.status = document.getElementById("fStatus").value;
    state.filter.kw = document.getElementById("fKw").value.trim();
    const p = new URLSearchParams();
    if (state.filter.class_id) p.set("class_id", state.filter.class_id);
    if (state.filter.status) p.set("status", state.filter.status);
    if (state.filter.kw) p.set("kw", state.filter.kw);
    const d = await api("/api/students?" + p.toString());
    state.students = d.students || [];
    renderRosterBody();
  };

  function cellVal(stu, key) {
    if (key === "class_name") return esc((stu.class_grade || "") + " " + (stu.class_name || "未分班"));
    if (key === "status") return `<span class="tag st-${stu.status}">${stu.status}</span>`;
    const v = stu[key];
    if (v == null || v === "") return '<span style="color:#cbd5e1">—</span>';
    if (SENSITIVE.has(key) && String(v).includes("*")) return `<span class="masked">${esc(v)}</span>`;
    return esc(v);
  }

  function renderRosterBody() {
    const body = document.getElementById("rosterBody");
    const canEdit = state.user.role !== "teacher";
    const stus = state.students;
    if (!stus.length) { body.innerHTML = '<div class="empty">暂无学生数据，可通过右上角「Excel导入」或「新增学生」录入</div>'; return; }
    const cols = [...LIST_COLS];
    state.customFields.forEach((f) => cols.push("extra." + f.label));
    if (state.view === "card") {
      body.innerHTML = `<div class="card-grid">${stus.map((s) => `
        <div class="stu-card">
          <div class="nm">${esc(s.name)} ${cellVal(s, "status")}</div>
          <div class="no">学号 ${esc(s.student_no)} · ${esc((s.class_grade || "") + " " + (s.class_name || ""))}</div>
          <div class="row">性别：${esc(s.gender || "—")}　职务：${esc(s.position || "—")}</div>
          <div class="row">家长：${esc(s.parent_name || "—")} ${cellVal(s, "parent_phone")}</div>
          <div class="ops">
            <button class="btn sm" onclick="showQueryCode(${s.id})">查询码</button>
            ${canEdit ? `<button class="btn sm" onclick='showStudentForm(${JSON.stringify(s.id)})'>编辑</button>
            <button class="btn sm" onclick="delStudent(${s.id},'${esc(s.name)}')">删除</button>` : ""}
          </div>
        </div>`).join("")}</div>`;
      return;
    }
    body.innerHTML = `
      <div style="margin-bottom:8px;color:var(--muted);font-size:13px" class="no-print">共 ${stus.length} 人${canEdit ? '，勾选后可批量调班/删除' : ""}</div>
      <div class="table-wrap"><table class="grid"><thead><tr>
        ${canEdit ? '<th><input type="checkbox" onchange="toggleAll(this.checked)"></th>' : ""}
        ${cols.map((k) => `<th>${k.startsWith("extra.") ? esc(k.slice(6)) : esc((BASE_FIELDS.find((f) => f.key === k) || { label: "班级" }).label)}</th>`).join("")}
        <th>操作</th>
      </tr></thead><tbody>
      ${stus.map((s) => `<tr>
        ${canEdit ? `<td><input type="checkbox" ${state.selected.has(s.id) ? "checked" : ""} onchange="toggleSel(${s.id},this.checked)"></td>` : ""}
        ${cols.map((k) => {
          if (k === "class_name") return `<td>${cellVal(s, k)}</td>`;
          if (k.startsWith("extra.")) return `<td>${esc((s.extra || {})[k.slice(6)] || "")}</td>`;
          return `<td>${cellVal(s, k)}</td>`;
        }).join("")}
        <td>
          <button class="btn sm" onclick="showQueryCode(${s.id})">查询码</button>
          ${canEdit ? `<button class="btn sm" onclick="showStudentForm(${s.id})">编辑</button>
          <button class="btn sm" onclick="delStudent(${s.id},'${esc(s.name)}')">删除</button>` : ""}
        </td></tr>`).join("")}
      </tbody></table></div>`;
  }
  window.toggleAll = function (on) {
    state.selected = on ? new Set(state.students.map((s) => s.id)) : new Set();
    renderRosterBody();
  };
  window.toggleSel = function (id, on) { on ? state.selected.add(id) : state.selected.delete(id); };

  // ----- 学生表单 -----
  window.showStudentForm = function (id) {
    const s = id ? state.students.find((x) => x.id === id) : null;
    const v = (k) => (s && s[k] != null ? esc(s[k]) : "");
    const item = (label, key, type, req) => `
      <div class="form-item"><label>${label}${req ? ' <span class="req">*</span>' : ""}</label>
      <input id="sf_${key}" type="${type || "text"}" value="${v(key)}"></div>`;
    modal(`
      <h3>${s ? "编辑学生" : "新增学生"}</h3>
      <div class="form-grid">
        ${item("学号", "student_no", "text", true)}
        ${item("姓名", "name", "text", true)}
        <div class="form-item"><label>性别</label><select id="sf_gender"><option value="">未填</option><option ${s && s.gender === "男" ? "selected" : ""}>男</option><option ${s && s.gender === "女" ? "selected" : ""}>女</option></select></div>
        ${item("出生日期", "birth", "date")}
        ${item("身份证号", "id_card")}
        ${item("手机号", "phone")}
        ${item("家长姓名", "parent_name")}
        ${item("家长手机号", "parent_phone")}
        ${item("家长2姓名", "parent2_name")}
        ${item("家长2手机号", "parent2_phone")}
        ${item("学籍信息", "school_status")}
        ${item("班级职务", "position")}
        <div class="form-item"><label>状态</label><select id="sf_status" onchange="document.getElementById('sf_dest_wrap').style.display=this.value==='转出'?'block':'none'">${STATUSES.map((x) => `<option ${s && s.status === x ? "selected" : ""}>${x}</option>`).join("")}</select></div>
        ${!s ? `<div class="form-item"><label>班级 <span class="req">*</span></label><select id="sf_class">${classOptions(false, state.filter.class_id)}</select></div>` : ""}
        <div class="form-item full" id="sf_dest_wrap" style="display:${s && s.status === "转出" ? "block" : "none"}"><label>转出去向 <span class="req">*</span></label><input id="sf_transfer_dest" value="${v("transfer_dest")}"></div>
        <div class="form-item full"><label>家庭住址</label><input id="sf_address" value="${v("address")}"></div>
        ${state.customFields.map((f) => `<div class="form-item"><label>${esc(f.label)}（自定义）</label><input data-extra="${esc(f.label)}" value="${esc((s && s.extra && s.extra[f.label]) || "")}"></div>`).join("")}
      </div>
      <div class="modal-foot"><button class="btn" onclick="closeModal()">取消</button>
      <button class="btn primary" onclick="submitStudent(${s ? s.id : "null"})">保存</button></div>`, 720);
  };

  window.submitStudent = async function (id) {
    const gv = (k) => { const e = document.getElementById("sf_" + k); return e ? e.value : undefined; };
    const payload = {
      student_no: gv("student_no"), name: gv("name"), gender: gv("gender"), birth: gv("birth"),
      id_card: gv("id_card"), phone: gv("phone"), address: gv("address"),
      parent_name: gv("parent_name"), parent_phone: gv("parent_phone"),
      parent2_name: gv("parent2_name"), parent2_phone: gv("parent2_phone"),
      school_status: gv("school_status"), position: gv("position"),
      status: gv("status"), transfer_dest: gv("transfer_dest"), extra: {},
    };
    document.querySelectorAll("[data-extra]").forEach((e) => { if (e.value.trim()) payload.extra[e.dataset.extra] = e.value.trim(); });
    if (!id) payload.class_id = parseInt(document.getElementById("sf_class").value) || null;
    const d = await api(id ? "/api/students/" + id : "/api/students", id ? "PUT" : "POST", payload);
    if (!d.ok) return toast(d.msg, true);
    closeModal(); toast("已保存"); reloadStudents();
  };

  window.delStudent = async function (id, name) {
    if (!confirm(`确定删除学生「${name}」？此操作不可恢复。`)) return;
    const d = await api("/api/students/" + id, "DELETE");
    if (!d.ok) return toast(d.msg, true);
    toast("已删除"); reloadStudents();
  };

  window.batchDelete = async function () {
    if (!state.selected.size) return toast("请先勾选学生", true);
    if (!confirm(`即将删除选中的 ${state.selected.size} 名学生，删除后不可恢复，是否继续？`)) return;
    if (!confirm(`【二次确认】确认永久删除这 ${state.selected.size} 名学生？`)) return;
    const d = await api("/api/students/batch-delete", "POST", { ids: [...state.selected] });
    if (!d.ok) return toast(d.msg, true);
    state.selected = new Set();
    toast(`已删除 ${d.deleted} 人`); reloadStudents();
  };

  // ----- 调班 -----
  window.showTransfer = function () {
    if (!state.selected.size) return toast("请先勾选要调班的学生", true);
    modal(`<h3>学生调班（已选 ${state.selected.size} 人）</h3>
      <div class="form-item"><label>目标班级 <span class="req">*</span></label><select id="tfClass">${classOptions(false)}</select></div>
      <div class="form-item" style="margin-top:10px"><label>调班原因</label><input id="tfReason" placeholder="选填"></div>
      <div class="modal-foot"><button class="btn" onclick="closeModal()">取消</button>
      <button class="btn primary" onclick="submitTransfer()">确认调班</button></div>`, 420);
  };
  window.submitTransfer = async function () {
    const to = parseInt(document.getElementById("tfClass").value);
    if (!to) return toast("请选择目标班级", true);
    const d = await api("/api/students/transfer", "POST", { ids: [...state.selected], to_class_id: to, reason: document.getElementById("tfReason").value });
    if (!d.ok) return toast(d.msg, true);
    closeModal(); state.selected = new Set();
    toast(`已调班 ${d.moved} 人`); reloadStudents();
  };

  // ----- 查询码 -----
  window.showQueryCode = function (id) {
    const s = state.students.find((x) => x.id === id);
    modal(`<h3>家长查询码</h3>
      <p style="margin-bottom:10px">学生：<b>${esc(s.name)}</b>（${esc(s.student_no)}）</p>
      <div style="font-size:34px;letter-spacing:6px;text-align:center;background:#f0fdf4;border:1px dashed #16a34a;border-radius:10px;padding:18px;color:#166534;font-family:monospace">${esc(s.query_code)}</div>
      <p style="margin-top:12px;color:var(--muted);font-size:13px">家长访问 <b>/query</b> 页面输入此码即可免登录查看自己孩子的信息。请妥善发放，勿公开。</p>
      <div class="modal-foot"><button class="btn" onclick="closeModal()">关闭</button></div>`, 420);
  };

  // ----- 导入 -----
  const HEADER_MAP = {
    "学号": "student_no", "姓名": "name", "性别": "gender", "出生日期": "birth",
    "身份证号": "id_card", "手机号": "phone", "家庭住址": "address",
    "家长姓名": "parent_name", "家长手机号": "parent_phone",
    "家长2姓名": "parent2_name", "家长2手机号": "parent2_phone",
    "学籍信息": "school_status", "班级职务": "position", "状态": "status", "转出去向": "transfer_dest",
  };

  window.showImport = function () {
    modal(`<h3>Excel 批量导入</h3>
      <div class="form-item"><label>目标班级 <span class="req">*</span></label><select id="imClass">${classOptions(false, state.filter.class_id)}</select></div>
      <div class="form-item" style="margin-top:10px"><label>选择 Excel 文件（.xlsx）</label><input type="file" id="imFile" accept=".xlsx,.xls"></div>
      <div class="form-item" style="margin-top:10px"><label>遇到错误行时</label>
        <select id="imMode"><option value="skip">跳过错误行，导入有效行</option><option value="all">有任何错误则全部不导入</option></select></div>
      <p style="margin-top:10px;font-size:13px;color:var(--muted)">没有模板？<a href="javascript:void(0)" onclick="downloadTemplate()" style="color:var(--primary)">下载导入模板</a>　·　系统自动校验重复学号、必填字段与格式</p>
      <div id="imResult"></div>
      <div class="modal-foot"><button class="btn" onclick="closeModal()">关闭</button>
      <button class="btn primary" id="imBtn" onclick="submitImport()">开始导入</button></div>`, 560);
  };

  window.downloadTemplate = function () {
    const headers = Object.keys(HEADER_MAP).concat(state.customFields.map((f) => f.label));
    const sample = ["2024001", "张三", "男", "2012-05-01", "", "", "XX小区1栋", "张父", "13800000000", "", "", "本校学籍", "", "在读", ""];
    const ws = XLSX.utils.aoa_to_sheet([headers, sample.concat(state.customFields.map(() => ""))]);
    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, ws, "花名册导入模板");
    XLSX.writeFile(wb, "花名册导入模板.xlsx");
  };

  window.submitImport = async function () {
    const classId = parseInt(document.getElementById("imClass").value);
    if (!classId) return toast("请选择目标班级", true);
    const file = document.getElementById("imFile").files[0];
    if (!file) return toast("请选择 Excel 文件", true);
    const btn = document.getElementById("imBtn");
    btn.disabled = true; btn.textContent = "解析中...";
    try {
      const buf = await file.arrayBuffer();
      const wb = XLSX.read(buf);
      const sheet = wb.Sheets[wb.SheetNames[0]];
      const aoa = XLSX.utils.sheet_to_json(sheet, { header: 1, defval: "" });
      if (aoa.length < 2) { toast("文件中没有数据行", true); btn.disabled = false; btn.textContent = "开始导入"; return; }
      const headers = aoa[0].map((h) => String(h).trim());
      const rows = aoa.slice(1).filter((r) => r.some((c) => String(c).trim() !== "")).map((r) => {
        const obj = { extra: {} };
        headers.forEach((h, i) => {
          const val = String(r[i] ?? "").trim();
          if (HEADER_MAP[h]) obj[HEADER_MAP[h]] = val;
          else if (h) obj.extra[h] = val;
        });
        return obj;
      });
      btn.textContent = "导入中...";
      const d = await api("/api/students/import", "POST", { class_id: classId, rows, mode: document.getElementById("imMode").value });
      btn.disabled = false; btn.textContent = "开始导入";
      const box = document.getElementById("imResult");
      box.innerHTML = `<div class="import-result"><table>
        <tr><th>Excel行</th><th>学号</th><th>姓名</th><th>结果</th></tr>
        ${(d.results || []).map((r) => `<tr><td>${r.row}</td><td>${esc(r.student_no)}</td><td>${esc(r.name)}</td>
          <td class="${r.ok ? "row-ok" : "row-err"}">${r.ok ? "✓ 成功" : "✗ " + esc(r.errors.join("；"))}</td></tr>`).join("")}
      </table></div>
      <p style="margin-top:10px;font-size:14px">导入完成：<b class="row-ok">成功 ${d.imported || 0} 行</b>　<b class="row-err">失败 ${d.failed ?? (d.results || []).filter((r) => !r.ok).length} 行</b></p>`;
      if (d.imported) reloadStudents();
    } catch (e) {
      btn.disabled = false; btn.textContent = "开始导入";
      toast("文件解析失败，请使用模板格式", true);
    }
  };

  // ----- 导出 / 打印 -----
  window.showExport = function () {
    const allFields = BASE_FIELDS.concat([{ key: "class_name", label: "班级" }, { key: "query_code", label: "家长查询码" }])
      .concat(state.customFields.map((f) => ({ key: "extra." + f.label, label: f.label + "（自定义）" })));
    const checked = new Set(["student_no", "name", "gender", "class_name", "status", "parent_name", "parent_phone"]);
    modal(`<h3>导出 / 打印</h3>
      <p style="margin-bottom:10px;color:var(--muted);font-size:13px">勾选要导出的字段（当前列表共 ${state.students.length} 人）</p>
      <div class="checkbox-list">${allFields.map((f) => `
        <label><input type="checkbox" class="exField" value="${f.key}" ${checked.has(f.key) ? "checked" : ""}> ${esc(f.label)}${SENSITIVE.has(f.key) ? ' <span style="color:var(--warn)">🔒</span>' : ""}</label>`).join("")}
      </div>
      <p style="margin-top:10px;font-size:12px;color:var(--muted)">🔒 为敏感字段：导出需输入本人密码二次验证，并记入操作日志。</p>
      <div class="modal-foot"><button class="btn" onclick="closeModal()">取消</button>
        <button class="btn" onclick="doPrint()">🖨 打印</button>
        <button class="btn primary" onclick="doExport()">导出 Excel</button></div>`, 640);
  };

  function selectedExportFields() {
    const labels = {};
    BASE_FIELDS.forEach((f) => (labels[f.key] = f.label));
    labels["class_name"] = "班级"; labels["query_code"] = "家长查询码";
    state.customFields.forEach((f) => (labels["extra." + f.label] = f.label));
    return [...document.querySelectorAll(".exField:checked")].map((e) => ({ key: e.value, label: labels[e.value] || e.value }));
  }

  async function ensureSensitiveOK(fields) {
    const hasSensitive = fields.some((f) => SENSITIVE.has(f.key));
    if (!hasSensitive) return true;
    return new Promise((resolve) => {
      modal(`<h3>敏感字段导出验证</h3>
        <p style="margin-bottom:12px;color:var(--muted)">您勾选了身份证号/手机号/住址等敏感字段，请输入本人登录密码以继续（将记录日志）：</p>
        <input type="password" id="svPw" style="width:100%;padding:10px;border:1px solid var(--border);border-radius:8px" placeholder="登录密码">
        <div class="modal-foot"><button class="btn" id="svCancel">取消</button><button class="btn primary" id="svOk">验证并导出</button></div>`, 420);
      document.getElementById("svCancel").onclick = () => { closeModal(); resolve(false); };
      document.getElementById("svOk").onclick = async () => {
        const d = await api("/api/verify-sensitive", "POST", { password: document.getElementById("svPw").value, purpose: "导出敏感字段: " + fields.filter((f) => SENSITIVE.has(f.key)).map((f) => f.label).join("/") });
        if (!d.ok) { toast(d.msg, true); return; }
        closeModal(); resolve(true);
      };
    });
  }

  function buildExportRows(fields) {
    return state.students.map((s) => fields.map((f) => {
      if (f.key === "class_name") return (s.class_grade || "") + " " + (s.class_name || "");
      if (f.key.startsWith("extra.")) return (s.extra || {})[f.key.slice(6)] || "";
      return s[f.key] ?? "";
    }));
  }

  window.doExport = async function () {
    const fields = selectedExportFields();
    if (!fields.length) return toast("请至少勾选一个字段", true);
    if (!(await ensureSensitiveOK(fields))) return;
    const aoa = [fields.map((f) => f.label)].concat(buildExportRows(fields));
    const ws = XLSX.utils.aoa_to_sheet(aoa);
    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, ws, "花名册");
    XLSX.writeFile(wb, `花名册导出_${new Date().toISOString().slice(0, 10)}.xlsx`);
    toast("已导出 Excel");
  };

  window.doPrint = async function () {
    const fields = selectedExportFields();
    if (!fields.length) return toast("请至少勾选一个字段", true);
    if (!(await ensureSensitiveOK(fields))) return;
    const rows = buildExportRows(fields);
    const w = window.open("", "_blank");
    w.document.write(`<html><head><meta charset="utf-8"><title>花名册打印</title>
      <style>body{font-family:"Microsoft YaHei";padding:20px}table{border-collapse:collapse;width:100%}th,td{border:1px solid #333;padding:6px 8px;font-size:12px}h2{text-align:center}</style></head><body>
      <h2>学生花名册</h2><p style="text-align:center;color:#666">导出时间：${new Date().toLocaleString()}　共 ${rows.length} 人</p>
      <table><tr>${fields.map((f) => `<th>${f.label}</th>`).join("")}</tr>
      ${rows.map((r) => `<tr>${r.map((c) => `<td>${String(c).replace(/</g, "&lt;")}</td>`).join("")}</tr>`).join("")}
      </table><script>window.print()<\/script></body></html>`);
    w.document.close();
  };

  // ----- 快照 -----
  window.showSnapshotCreate = function () {
    const sem = new Date().getFullYear() + "-" + (new Date().getMonth() + 1) + " 学期末";
    modal(`<h3>生成花名册快照</h3>
      <div class="form-item"><label>快照范围</label><select id="snClass"><option value="">全部可见班级</option>${classOptions(false).replace('value=""', 'value="" disabled')}</select></div>
      <div class="form-item" style="margin-top:10px"><label>学期名称</label><input id="snSem" value="${sem}"></div>
      <p style="margin-top:10px;font-size:13px;color:var(--muted)">快照将冻结各班级当前学生名单（学号/姓名/性别/状态/职务），用于日后追溯学生当时所在班级。</p>
      <div class="modal-foot"><button class="btn" onclick="closeModal()">取消</button>
      <button class="btn primary" onclick="submitSnapshot()">生成快照</button></div>`, 460);
  };
  window.submitSnapshot = async function () {
    const cid = document.getElementById("snClass").value;
    const d = await api("/api/snapshots", "POST", { class_id: cid ? parseInt(cid) : null, semester: document.getElementById("snSem").value });
    if (!d.ok) return toast(d.msg, true);
    closeModal(); toast(`已生成 ${d.count} 个班级快照`);
  };

  async function pageSnapshots() {
    const main = document.getElementById("main");
    main.innerHTML = `<h2 class="page-title">历史快照</h2><div class="page-desc">每学期末冻结的花名册名单，可追溯学生当时所在班级</div>
      <div class="card"><div class="toolbar"><button class="btn success" onclick="showSnapshotCreate()">📸 生成快照</button></div><div id="snBody">加载中...</div></div>`;
    const d = await api("/api/snapshots");
    document.getElementById("snBody").innerHTML = d.items.length ? `<table class="grid"><thead><tr><th>学期</th><th>班级</th><th>操作人</th><th>生成时间</th><th>操作</th></tr></thead>
      <tbody>${d.items.map((s) => `<tr><td>${esc(s.semester)}</td><td>${esc(s.class_name)}</td><td>${esc(s.operator)}</td><td>${esc(s.created_at)}</td>
      <td><button class="btn sm" onclick="viewSnapshot(${s.id})">查看名单</button></td></tr>`).join("")}</tbody></table>` : '<div class="empty">暂无快照</div>';
  }
  window.viewSnapshot = async function (id) {
    const d = await api("/api/snapshots/" + id);
    if (!d.ok) return toast(d.msg, true);
    const s = d.snapshot;
    modal(`<h3>${esc(s.semester)} · ${esc(s.class_name)}（${s.data.students.length} 人）</h3>
      <div class="import-result" style="max-height:400px"><table>
      <tr><th>学号</th><th>姓名</th><th>性别</th><th>当时状态</th><th>职务</th></tr>
      ${s.data.students.map((x) => `<tr><td>${esc(x.student_no)}</td><td>${esc(x.name)}</td><td>${esc(x.gender || "")}</td><td>${esc(x.status)}</td><td>${esc(x.position || "")}</td></tr>`).join("")}
      </table></div>
      <div class="modal-foot"><button class="btn" onclick="closeModal()">关闭</button></div>`, 560);
  };

  // ---------- 班级管理 ----------
  async function pageClasses() {
    const main = document.getElementById("main");
    const isAdmin = state.user.role === "admin";
    main.innerHTML = `<h2 class="page-title">班级管理</h2><div class="page-desc">创建班级、设置班主任、毕业归档</div>
      <div class="card">${isAdmin ? '<div class="toolbar"><button class="btn primary" onclick="showClassForm()">+ 创建班级</button></div>' : ""}
      <div class="table-wrap"><table class="grid"><thead><tr><th>年级</th><th>班级名称</th><th>班主任</th><th>人数</th><th>状态</th><th>创建时间</th>${isAdmin ? "<th>操作</th>" : ""}</tr></thead>
      <tbody>${state.classes.map((c) => `<tr>
        <td>${esc(c.grade || "—")}</td><td><b>${esc(c.name)}</b></td><td>${esc(c.head_teacher_name || "未设置")}</td>
        <td>${c.student_count}</td><td><span class="tag ${c.status}">${c.status === "active" ? "在用" : "已归档"}</span></td>
        <td>${esc((c.created_at || "").slice(0, 10))}</td>
        ${isAdmin ? `<td><button class="btn sm" onclick="showClassForm(${c.id})">编辑</button>
        ${c.status === "active" ? `<button class="btn sm" onclick="archiveClass(${c.id},'${esc(c.name)}')">毕业归档</button>` : `<button class="btn sm" onclick="unarchiveClass(${c.id})">恢复</button>`}</td>` : ""}
      </tr>`).join("")}</tbody></table></div></div>`;
  }
  window.showClassForm = async function (id) {
    const c = id ? state.classes.find((x) => x.id === id) : null;
    const d = await api("/api/users");
    const heads = (d.users || []).filter((u) => u.role === "head_teacher" || u.role === "admin");
    modal(`<h3>${c ? "编辑班级" : "创建班级"}</h3>
      <div class="form-item"><label>年级</label><input id="cfGrade" value="${c ? esc(c.grade || "") : ""}" placeholder="如：三年级"></div>
      <div class="form-item" style="margin-top:10px"><label>班级名称 <span class="req">*</span></label><input id="cfName" value="${c ? esc(c.name) : ""}" placeholder="如：2班"></div>
      <div class="form-item" style="margin-top:10px"><label>班主任</label><select id="cfHead"><option value="">暂不设置</option>
        ${heads.map((u) => `<option value="${u.id}" ${c && c.head_teacher_id === u.id ? "selected" : ""}>${esc(u.name)}（${roleName(u.role)}）</option>`).join("")}</select></div>
      <div class="modal-foot"><button class="btn" onclick="closeModal()">取消</button>
      <button class="btn primary" onclick="submitClass(${c ? c.id : "null"})">保存</button></div>`, 440);
  };
  window.submitClass = async function (id) {
    const payload = { grade: document.getElementById("cfGrade").value, name: document.getElementById("cfName").value, head_teacher_id: parseInt(document.getElementById("cfHead").value) || null };
    const d = await api(id ? "/api/classes/" + id : "/api/classes", id ? "PUT" : "POST", payload);
    if (!d.ok) return toast(d.msg, true);
    closeModal(); toast("已保存");
    const cls = await api("/api/classes"); state.classes = cls.classes; pageClasses();
  };
  window.archiveClass = async function (id, name) {
    if (!confirm(`确定将「${name}」毕业归档？归档后不再出现在常规选项中。`)) return;
    const d = await api("/api/classes/" + id, "PUT", { status: "archived" });
    if (!d.ok) return toast(d.msg, true);
    toast("已归档"); const cls = await api("/api/classes"); state.classes = cls.classes; pageClasses();
  };
  window.unarchiveClass = async function (id) {
    const d = await api("/api/classes/" + id, "PUT", { status: "active" });
    if (!d.ok) return toast(d.msg, true);
    toast("已恢复"); const cls = await api("/api/classes"); state.classes = cls.classes; pageClasses();
  };

  // ---------- 调班记录 ----------
  async function pageTransfers() {
    const main = document.getElementById("main");
    main.innerHTML = `<h2 class="page-title">调班记录</h2><div class="page-desc">最近 500 条调班历史</div><div class="card" id="tfBody">加载中...</div>`;
    const d = await api("/api/transfers");
    document.getElementById("tfBody").innerHTML = d.items.length ? `<div class="table-wrap"><table class="grid">
      <thead><tr><th>学生</th><th>原班级</th><th>新班级</th><th>原因</th><th>操作人</th><th>时间</th></tr></thead>
      <tbody>${d.items.map((t) => `<tr><td>${esc(t.student_name)}</td><td>${esc(t.from_class_name || "—")}</td><td>${esc(t.to_class_name)}</td>
      <td>${esc(t.reason || "—")}</td><td>${esc(t.operator)}</td><td>${esc(t.created_at)}</td></tr>`).join("")}</tbody></table></div>`
      : '<div class="empty">暂无调班记录</div>';
  }

  // ---------- 自定义字段 ----------
  async function pageFields() {
    const main = document.getElementById("main");
    main.innerHTML = `<h2 class="page-title">自定义字段</h2><div class="page-desc">为花名册扩展自定义列（如：民族、特长、备注），导入模板与学生表单会自动包含</div>
      <div class="card"><div class="toolbar"><input id="nfLabel" placeholder="新字段名称（≤20字）"><button class="btn primary" onclick="addField()">+ 添加字段</button></div>
      <div id="cfBody"></div></div>`;
    renderFieldList();
  }
  function renderFieldList() {
    document.getElementById("cfBody").innerHTML = state.customFields.length ? `<table class="grid"><thead><tr><th>字段名</th><th>创建时间</th><th>操作</th></tr></thead>
      <tbody>${state.customFields.map((f) => `<tr><td>${esc(f.label)}</td><td>${esc(f.created_at)}</td>
      <td><button class="btn sm" onclick="delField(${f.id})">删除</button></td></tr>`).join("")}</tbody></table>` : '<div class="empty">暂无自定义字段</div>';
  }
  window.addField = async function () {
    const d = await api("/api/custom-fields", "POST", { label: document.getElementById("nfLabel").value });
    if (!d.ok) return toast(d.msg, true);
    const cf = await api("/api/custom-fields"); state.customFields = cf.fields; renderFieldList(); toast("已添加");
  };
  window.delField = async function (id) {
    if (!confirm("删除字段后，学生已填写的该字段数据将保留但不再显示，确定？")) return;
    const d = await api("/api/custom-fields/" + id, "DELETE");
    if (!d.ok) return toast(d.msg, true);
    const cf = await api("/api/custom-fields"); state.customFields = cf.fields; renderFieldList();
  };

  // ---------- 日志 ----------
  async function pageLogs() {
    const main = document.getElementById("main");
    main.innerHTML = `<h2 class="page-title">操作日志</h2><div class="page-desc">导入、导出、删除、调班、敏感验证等关键操作（最近500条）</div>
      <div class="card"><div class="toolbar"><input id="logKw" placeholder="搜索操作/详情/用户" onkeydown="if(event.key==='Enter')loadLogs()"><button class="btn" onclick="loadLogs()">查询</button></div>
      <div id="logBody">加载中...</div></div>`;
    await loadLogs();
  }
  window.loadLogs = async function () {
    const kw = document.getElementById("logKw").value.trim();
    const d = await api("/api/logs" + (kw ? "?kw=" + encodeURIComponent(kw) : ""));
    if (!d.ok) { document.getElementById("logBody").innerHTML = `<div class="empty">${esc(d.msg)}</div>`; return; }
    document.getElementById("logBody").innerHTML = d.logs.length ? `<div class="table-wrap"><table class="grid">
      <thead><tr><th>时间</th><th>用户</th><th>操作</th><th>详情</th><th>IP</th></tr></thead>
      <tbody>${d.logs.map((l) => `<tr><td>${esc(l.created_at)}</td><td>${esc(l.username)}</td><td><b>${esc(l.action)}</b></td>
      <td style="white-space:normal;max-width:420px">${esc(l.detail || "")}</td><td>${esc(l.ip || "")}</td></tr>`).join("")}</tbody></table></div>`
      : '<div class="empty">暂无日志</div>';
  };

  // ---------- 用户与权限 ----------
  async function pageUsers() {
    const main = document.getElementById("main");
    main.innerHTML = `<h2 class="page-title">用户与权限</h2><div class="page-desc">账号管理 + 任课教师任教班级分配（决定其可见范围）</div>
      <div class="card"><div class="toolbar"><button class="btn primary" onclick="showUserForm()">+ 新建用户</button></div><div id="userBody">加载中...</div></div>
      <div class="card"><h3 style="margin-bottom:12px">任课分配（任课教师 → 班级/科目）</h3>
      <div class="toolbar"><select id="asTeacher"></select><select id="asClass">${classOptions(false)}</select>
      <input id="asSubject" placeholder="科目，如：数学"><button class="btn primary" onclick="assignTC()">分配</button></div>
      <div id="tcBody">加载中...</div></div>`;
    const d = await api("/api/users");
    document.getElementById("userBody").innerHTML = `<div class="table-wrap"><table class="grid">
      <thead><tr><th>用户名</th><th>姓名</th><th>角色</th><th>创建时间</th><th>操作</th></tr></thead>
      <tbody>${d.users.map((u) => `<tr><td>${esc(u.username)}</td><td>${esc(u.name)}</td><td>${roleName(u.role)}</td><td>${esc((u.created_at || "").slice(0, 10))}</td>
      <td>${u.id !== state.user.id ? `<button class="btn sm" onclick="resetPw(${u.id})">重置密码</button> <button class="btn sm" onclick="delUser(${u.id},'${esc(u.name)}')">删除</button>` : '<span style="color:var(--muted)">当前登录</span>'}</td></tr>`).join("")}</tbody></table></div>`;
    document.getElementById("asTeacher").innerHTML = d.users.filter((u) => u.role === "teacher").map((u) => `<option value="${u.id}">${esc(u.name)}（任课教师）</option>`).join("") || "<option value=''>暂无任课教师账号</option>";
    await loadTC();
  }
  async function loadTC() {
    const d = await api("/api/teacher-class");
    document.getElementById("tcBody").innerHTML = d.items.length ? `<table class="grid">
      <thead><tr><th>教师</th><th>班级</th><th>科目</th><th>操作</th></tr></thead>
      <tbody>${d.items.map((t) => `<tr><td>${esc(t.teacher_name)}</td><td>${esc(t.class_name)}</td><td>${esc(t.subject || "—")}</td>
      <td><button class="btn sm" onclick="delTC(${t.id})">移除</button></td></tr>`).join("")}</tbody></table>` : '<div class="empty">暂无分配</div>';
  }
  window.assignTC = async function () {
    const tid = parseInt(document.getElementById("asTeacher").value);
    const cid = parseInt(document.getElementById("asClass").value);
    if (!tid || !cid) return toast("请选择教师和班级", true);
    const d = await api("/api/teacher-class", "POST", { teacher_id: tid, class_id: cid, subject: document.getElementById("asSubject").value });
    if (!d.ok) return toast(d.msg, true);
    toast("已分配"); loadTC();
  };
  window.delTC = async function (id) { await api("/api/teacher-class/" + id, "DELETE"); loadTC(); };
  window.showUserForm = function () {
    modal(`<h3>新建用户</h3>
      <div class="form-item"><label>用户名 <span class="req">*</span></label><input id="ufName"></div>
      <div class="form-item" style="margin-top:10px"><label>姓名 <span class="req">*</span></label><input id="ufReal"></div>
      <div class="form-item" style="margin-top:10px"><label>角色</label><select id="ufRole">
        <option value="head_teacher">班主任</option><option value="teacher">任课教师</option><option value="admin">管理员</option></select></div>
      <div class="form-item" style="margin-top:10px"><label>初始密码</label><input id="ufPw" value="123456"></div>
      <div class="modal-foot"><button class="btn" onclick="closeModal()">取消</button><button class="btn primary" onclick="submitUser()">创建</button></div>`, 420);
  };
  window.submitUser = async function () {
    const d = await api("/api/users", "POST", { username: ufName.value, name: ufReal.value, role: ufRole.value, password: ufPw.value });
    if (!d.ok) return toast(d.msg, true);
    closeModal(); toast("已创建"); pageUsers();
  };
  window.resetPw = async function (id) {
    const pw = prompt("输入新密码（至少6位）：", "123456");
    if (!pw) return;
    const d = await api(`/api/users/${id}/reset-password`, "POST", { password: pw });
    if (!d.ok) return toast(d.msg, true);
    toast("已重置");
  };
  window.delUser = async function (id, name) {
    if (!confirm(`确定删除用户「${name}」？其班主任/任课关联将一并清除。`)) return;
    const d = await api("/api/users/" + id, "DELETE");
    if (!d.ok) return toast(d.msg, true);
    toast("已删除"); pageUsers();
  };

  // ---------- 成绩管理 ----------
  async function pageGrades() {
    const main = document.getElementById("main");
    const canManage = state.user.role !== "teacher";
    main.innerHTML = `<h2 class="page-title">成绩管理</h2>
      <div class="page-desc">支持分数制/等第制录入，自动生成排名、优秀率/及格率/低分率、偏科与临界生名单。成绩发布后家长仅可见自己孩子成绩。</div>
      <div class="card no-print"><div class="toolbar">
        <select id="gClass">${classOptions(true)}</select>
        ${canManage ? '<button class="btn primary" onclick="showExamForm()">+ 新建考试</button>' : ""}
      </div><div id="gBody">选择班级后加载考试...</div></div>`;
    if (state.filter.class_id) document.getElementById("gClass").value = state.filter.class_id;
    document.getElementById("gClass").onchange = loadExams;
    await loadExams();
  }
  async function loadExams() {
    const cid = document.getElementById("gClass").value;
    state.filter.class_id = cid;
    if (!cid) { document.getElementById("gBody").innerHTML = '<div class="empty">请选择班级</div>'; return; }
    const d = await api("/api/exams?class_id=" + cid);
    const canManage = state.user.role !== "teacher";
    document.getElementById("gBody").innerHTML = d.exams.length ? `<table class="grid">
      <thead><tr><th>考试名称</th><th>日期</th><th>类型</th><th>满分/及格</th><th>录入条数</th><th>状态</th><th>操作</th></tr></thead><tbody>
      ${d.exams.map((e) => `<tr><td><b>${esc(e.name)}</b></td><td>${esc(e.date || "")}</td><td>${e.mode === "score" ? "分数制" : "等第制"}</td>
        <td>${e.full_marks} / ${e.pass_line}</td><td>${e.score_count}</td>
        <td>${e.published ? '<span class="tag active">已发布</span>' : '<span class="tag archived">未发布</span>'}</td>
        <td>${canManage ? `<button class="btn sm" onclick="showScoreEntry(${e.id})">录入</button>
          <button class="btn sm" onclick="showAnalysis(${e.id})">分析</button>
          <button class="btn sm" onclick="togglePublish(${e.id},${e.published})">${e.published ? "取消发布" : "发布"}</button>
          <button class="btn sm" onclick="delExam(${e.id})">删除</button>` : `<button class="btn sm" onclick="showAnalysis(${e.id})">查看分析</button>`}</td></tr>`).join("")}
      </tbody></table>` : '<div class="empty">该班级暂无考试，点击「新建考试」开始</div>';
  }
  window.showExamForm = function () {
    modal(`<h3>新建考试</h3>
      <div class="form-item"><label>考试名称 <span class="req">*</span></label><input id="exName" placeholder="如：2026春季期中"></div>
      <div class="form-item" style="margin-top:10px"><label>日期</label><input id="exDate" type="date" value="${new Date().toISOString().slice(0, 10)}"></div>
      <div class="form-item" style="margin-top:10px"><label>计分方式</label><select id="exMode" onchange="document.getElementById('exFullWrap').style.display=this.value==='score'?'block':'none'">
        <option value="score">分数制</option><option value="level">等第制</option></select></div>
      <div class="form-item" id="exFullWrap"><label>满分 / 及格线</label>
        <div style="display:flex;gap:10px"><input id="exFull" type="number" value="100" style="width:50%"><input id="exPass" type="number" value="60" style="width:50%"></div></div>
      <div class="form-item" style="margin-top:10px"><label>科目（逗号分隔，如：语文,数学,英语）</label><input id="exSubjects" placeholder="语文,数学,英语"></div>
      <div class="modal-foot"><button class="btn" onclick="closeModal()">取消</button><button class="btn primary" onclick="submitExam()">创建</button></div>`, 480);
  };
  window.submitExam = async function () {
    const cid = parseInt(document.getElementById("gClass").value);
    if (!cid) return toast("请选择班级", true);
    const subjects = document.getElementById("exSubjects").value.split(/[,，]/).map((s) => s.trim()).filter(Boolean);
    if (!subjects.length) return toast("请至少填写一个科目", true);
    const d = await api("/api/exams", "POST", {
      name: document.getElementById("exName").value, class_id: cid, date: document.getElementById("exDate").value,
      mode: document.getElementById("exMode").value, full_marks: parseFloat(document.getElementById("exFull").value) || 100,
      pass_line: parseFloat(document.getElementById("exPass").value) || 60,
    });
    if (!d.ok) return toast(d.msg, true);
    closeModal(); toast("已创建，进入录入"); showScoreEntry(d.id, subjects);
  };
  window.showScoreEntry = async function (eid, initSubjects) {
    const d = await api("/api/exams/" + eid);
    const subj = (d.subjects && d.subjects.length) ? d.subjects : (initSubjects || []);
    if (!subj.length) return toast("该考试暂无科目，请重新创建并填写科目", true);
    const ex = d.exam, isLevel = ex.mode === "level";
    const head = subj.map((s) => `<th>${esc(s)}</th>`).join("");
    const body = d.students.map((s) => {
      const g = d.grid[s.id] || {};
      const cells = subj.map((s2) => {
        const v = g[s2] || {};
        if (isLevel) return `<td><select class="sc_${s.id}" data-sub="${esc(s2)}">${["", "优", "良", "中", "及格", "不及格"].map((o) => `<option ${v.level === o ? "selected" : ""}>${o}</option>`).join("")}</select></td>`;
        return `<td><input class="sc_${s.id}" data-sub="${esc(s2)}" type="number" step="0.5" style="width:72px" value="${v.value != null ? v.value : ""}"></td>`;
      }).join("");
      return `<tr><td>${esc(s.name)}<br><span style="color:#94a3b8;font-size:12px">${esc(s.student_no)}</span></td>${cells}</tr>`;
    }).join("");
    modal(`<h3>录入成绩：${esc(ex.name)}（${isLevel ? "等第制" : "分数制"}）</h3>
      <div class="table-wrap"><table class="grid"><thead><tr><th>学生</th>${head}</tr></thead><tbody>${body}</tbody></table></div>
      <div class="modal-foot"><button class="btn" onclick="closeModal()">取消</button><button class="btn primary" onclick="submitScores(${eid})">保存成绩</button></div>`, 760);
  };
  window.submitScores = async function (eid) {
    const d = await api("/api/exams/" + eid);
    const rows = [];
    d.students.forEach((s) => {
      document.querySelectorAll(".sc_" + s.id).forEach((el) => {
        rows.push({ student_id: s.id, subject: el.dataset.sub, value: el.value, level: el.value });
      });
    });
    const res = await api("/api/exams/" + eid + "/scores", "POST", { rows });
    if (!res.ok) return toast(res.msg, true);
    closeModal(); toast("已保存"); loadExams();
  };
  window.showAnalysis = async function (eid) {
    const d = await api("/api/exams/" + eid + "/analysis");
    if (!d.ok) return toast(d.msg, true);
    const a = d.analysis;
    const rankHtml = a.ranking.map((r) => `<tr><td>${r.rank}</td><td>${esc(r.name)}</td><td>${r.total != null ? r.total : "—"}</td><td>${r.avg != null ? r.avg : "—"}</td></tr>`).join("");
    const rateHtml = a.subject_rates.map((s) => `<tr><td>${esc(s.subject)}</td><td>${s.avg != null ? s.avg : "—"}</td><td>${s.excellent}%</td><td>${s.passed}%</td><td>${s.low}%</td></tr>`).join("");
    modal(`<h3>成绩分析</h3>
      <div style="margin-bottom:8px">班级平均分：<b>${a.class_avg != null ? a.class_avg : "—"}</b>　满分/及格：${a.full} / ${a.pass}</div>
      <h4 style="margin:12px 0 6px">班级排名</h4><div class="table-wrap"><table class="grid"><thead><tr><th>名次</th><th>姓名</th><th>总分</th><th>平均</th></tr></thead><tbody>${rankHtml}</tbody></table></div>
      <h4 style="margin:14px 0 6px">各科 优秀率/及格率/低分率</h4><div class="table-wrap"><table class="grid"><thead><tr><th>科目</th><th>平均</th><th>优秀率</th><th>及格率</th><th>低分率</th></tr></thead><tbody>${rateHtml}</tbody></table></div>
      <h4 style="margin:14px 0 6px">提优补差名单</h4>
      <p style="margin-bottom:4px">偏科生（最高最低分差≥30 / 等第差距大）：<b>${a.bias.length ? esc(a.bias.join("、")) : "无"}</b></p>
      <p>临界生（平均分接近及格线±10）：<b>${a.critical.length ? esc(a.critical.join("、")) : "无"}</b></p>
      <div class="modal-foot"><button class="btn" onclick="closeModal()">关闭</button></div>`, 720);
  };
  window.togglePublish = async function (eid, cur) {
    const d = await api("/api/exams/" + eid + "/publish", "PUT", { published: !cur });
    if (!d.ok) return toast(d.msg, true);
    toast("已" + (!cur ? "发布" : "取消发布")); loadExams();
  };
  window.delExam = async function (eid) {
    if (!confirm("删除该考试将同时删除其所有成绩，确定？")) return;
    const d = await api("/api/exams/" + eid, "DELETE");
    if (!d.ok) return toast(d.msg, true);
    toast("已删除"); loadExams();
  };

  // ---------- 考勤管理 ----------
  async function pageAttendance() {
    const main = document.getElementById("main");
    const canManage = state.user.role !== "teacher";
    main.innerHTML = `<h2 class="page-title">考勤管理</h2>
      <div class="page-desc">登记出勤/迟到/请假/旷课，查看日历并一键统计月度出勤率。老师可见本班，家长仅见自己孩子。</div>
      <div class="card no-print"><div class="toolbar">
        <select id="aClass">${classOptions(true)}</select>
        <input id="aMonth" type="month" value="${new Date().toISOString().slice(0, 7)}">
        <button class="btn" onclick="loadAttendance()">查看日历</button>
        ${canManage ? '<button class="btn primary" onclick="showAttMark()">登记当天考勤</button>' : ""}
        <button class="btn" onclick="loadAttStats()">月度统计</button>
      </div><div id="aBody">选择班级与月份后查看</div></div>`;
    if (state.filter.class_id) document.getElementById("aClass").value = state.filter.class_id;
    await loadAttendance();
  }
  async function loadAttendance() {
    const cid = document.getElementById("aClass").value, month = document.getElementById("aMonth").value;
    if (!cid) { document.getElementById("aBody").innerHTML = '<div class="empty">请选择班级</div>'; return; }
    const d = await api("/api/attendance?class_id=" + cid + "&month=" + month);
    const color = { "出勤": "#dcfce7", "迟到": "#fef3c7", "请假": "#e0e7ff", "旷课": "#fee2e2" };
    const txt = { "出勤": "✓", "迟到": "迟", "请假": "假", "旷课": "旷" };
    const head = d.days.map((day) => `<th>${day}</th>`).join("");
    const body = d.students.map((s) => {
      const g = d.grid[s.id] || {};
      const cells = d.days.map((day) => {
        const c = g[day];
        if (!c) return "<td></td>";
        return `<td style="background:${color[c.status]}" title="${esc(c.note || "")}">${txt[c.status]}</td>`;
      }).join("");
      return `<tr><td>${esc(s.name)}</td>${cells}</tr>`;
    }).join("");
    document.getElementById("aBody").innerHTML = `<div class="table-wrap"><table class="grid"><thead><tr><th>学生</th>${head}</tr></thead><tbody>${body}</tbody></table></div>
      <p style="margin-top:8px;font-size:12px;color:var(--muted)">图例：✓出勤　迟迟到　假请假　旷旷课</p>`;
  }
  window.showAttMark = async function () {
    const cid = document.getElementById("aClass").value, month = document.getElementById("aMonth").value;
    if (!cid) return toast("请选择班级", true);
    const d = await api("/api/attendance?class_id=" + cid + "&month=" + month);
    const today = month + "-" + new Date().toISOString().slice(8, 10);
    const body = d.students.map((s) => {
      const c = (d.grid[s.id] && d.grid[s.id][today.slice(8, 10)]) || {};
      const opts = ["出勤", "迟到", "请假", "旷课"].map((o) => `<option ${c.status === o ? "selected" : ""}>${o}</option>`).join("");
      return `<tr><td>${esc(s.name)}</td><td><select class="at_${s.id}">${opts}</select></td><td><input class="atn_${s.id}" placeholder="备注" value="${esc(c.note || "")}"></td></tr>`;
    }).join("");
    modal(`<h3>登记考勤</h3>
      <div class="form-item" style="margin-bottom:10px"><label>日期</label><input id="atDate" type="date" value="${today}" style="width:200px"></div>
      <div class="table-wrap"><table class="grid"><thead><tr><th>学生</th><th>状态</th><th>备注</th></tr></thead><tbody>${body}</tbody></table></div>
      <div class="modal-foot"><button class="btn" onclick="closeModal()">取消</button><button class="btn primary" onclick="submitAtt()">保存考勤</button></div>`, 600);
  };
  window.submitAtt = async function () {
    const cid = parseInt(document.getElementById("aClass").value), date = document.getElementById("atDate").value;
    if (!date) return toast("请选择日期", true);
    const d = await api("/api/attendance?class_id=" + cid + "&month=" + date.slice(0, 7));
    const rows = [];
    d.students.forEach((s) => {
      const sel = document.querySelector(".at_" + s.id), note = document.querySelector(".atn_" + s.id);
      if (sel) rows.push({ student_id: s.id, status: sel.value, note: note ? note.value : "" });
    });
    const res = await api("/api/attendance", "POST", { class_id: cid, date, rows });
    if (!res.ok) return toast(res.msg, true);
    closeModal(); toast("已保存"); loadAttendance();
  };
  async function loadAttStats() {
    const cid = document.getElementById("aClass").value, month = document.getElementById("aMonth").value;
    if (!cid || !month) return toast("请选择班级与月份", true);
    const d = await api("/api/attendance/stats?class_id=" + cid + "&month=" + month);
    if (!d.ok) return toast(d.msg, true);
    const body = d.per.map((p) => `<tr><td>${esc(p.name)}</td><td>${p.total}</td><td>${p.present}</td><td>${p.absent}</td><td>${p.rate != null ? p.rate + "%" : "—"}</td></tr>`).join("");
    modal(`<h3>月度出勤统计（${month}）</h3>
      <div style="margin-bottom:10px">班级整体出勤率：<b>${d.class_rate != null ? d.class_rate + "%" : "—"}</b></div>
      <div class="table-wrap"><table class="grid"><thead><tr><th>学生</th><th>应记天数</th><th>出勤(+迟到)</th><th>缺勤</th><th>出勤率</th></tr></thead><tbody>${body}</tbody></table></div>
      <div class="modal-foot"><button class="btn" onclick="closeModal()">关闭</button></div>`, 600);
  }

  // ---------- 启动 ----------
  (async function () {
    const d = await api("/api/me");
    if (d.ok) { state.user = d.user; await boot(); }
    else renderLogin();
  })();
})();
