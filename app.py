# -*- coding: utf-8 -*-
"""
班级管理系统 - 后端服务
运行: python app.py  (或双击 start.bat)
局域网访问: http://<本机IP>:8000
"""
import os
import re
import json
import sqlite3
import hashlib
import secrets
import datetime
import calendar
from functools import wraps

from flask import Flask, request, jsonify, session, send_from_directory, g

BASE_DIR = os.path.dirname(os.path.abspath(__file__))
DB_PATH = os.path.join(BASE_DIR, "data.db")

app = Flask(__name__, static_folder="static", static_url_path="/static")
app.secret_key = secrets.token_hex(32)
app.config["JSON_AS_ASCII"] = False

STUDENT_STATUSES = ["在读", "请假", "休学", "转出", "毕业"]
SENSITIVE_FIELDS = {"id_card", "phone", "address", "parent_phone"}

# ---------------- DB ----------------

def get_db():
    if "db" not in g:
        g.db = sqlite3.connect(DB_PATH)
        g.db.row_factory = sqlite3.Row
        g.db.execute("PRAGMA foreign_keys = ON")
    return g.db

@app.teardown_appcontext
def close_db(exc):
    db = g.pop("db", None)
    if db is not None:
        db.close()

def init_db():
    db = sqlite3.connect(DB_PATH)
    c = db.cursor()
    c.executescript("""
    CREATE TABLE IF NOT EXISTS users(
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        username TEXT UNIQUE NOT NULL,
        password_hash TEXT NOT NULL,
        name TEXT NOT NULL,
        role TEXT NOT NULL CHECK(role IN ('admin','head_teacher','teacher')),
        created_at TEXT DEFAULT CURRENT_TIMESTAMP
    );
    CREATE TABLE IF NOT EXISTS classes(
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        name TEXT NOT NULL,
        grade TEXT,
        head_teacher_id INTEGER REFERENCES users(id),
        status TEXT DEFAULT 'active' CHECK(status IN ('active','archived')),
        created_at TEXT DEFAULT CURRENT_TIMESTAMP
    );
    CREATE TABLE IF NOT EXISTS teacher_class(
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        teacher_id INTEGER NOT NULL REFERENCES users(id),
        class_id INTEGER NOT NULL REFERENCES classes(id),
        subject TEXT,
        UNIQUE(teacher_id, class_id, subject)
    );
    CREATE TABLE IF NOT EXISTS students(
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        student_no TEXT UNIQUE NOT NULL,
        name TEXT NOT NULL,
        gender TEXT,
        birth TEXT,
        id_card TEXT,
        phone TEXT,
        address TEXT,
        parent_name TEXT,
        parent_phone TEXT,
        parent2_name TEXT,
        parent2_phone TEXT,
        school_status TEXT,
        position TEXT,
        status TEXT DEFAULT '在读',
        transfer_dest TEXT,
        class_id INTEGER REFERENCES classes(id),
        query_code TEXT UNIQUE,
        extra TEXT DEFAULT '{}',
        created_at TEXT DEFAULT CURRENT_TIMESTAMP,
        updated_at TEXT DEFAULT CURRENT_TIMESTAMP
    );
    CREATE TABLE IF NOT EXISTS transfers(
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        student_id INTEGER NOT NULL,
        student_name TEXT,
        from_class_id INTEGER,
        from_class_name TEXT,
        to_class_id INTEGER,
        to_class_name TEXT,
        reason TEXT,
        operator TEXT,
        created_at TEXT DEFAULT CURRENT_TIMESTAMP
    );
    CREATE TABLE IF NOT EXISTS snapshots(
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        class_id INTEGER,
        class_name TEXT,
        semester TEXT NOT NULL,
        data TEXT NOT NULL,
        operator TEXT,
        created_at TEXT DEFAULT CURRENT_TIMESTAMP
    );
    CREATE TABLE IF NOT EXISTS logs(
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        user_id INTEGER,
        username TEXT,
        action TEXT NOT NULL,
        detail TEXT,
        ip TEXT,
        created_at TEXT DEFAULT CURRENT_TIMESTAMP
    );
    CREATE TABLE IF NOT EXISTS custom_fields(
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        label TEXT UNIQUE NOT NULL,
        created_at TEXT DEFAULT CURRENT_TIMESTAMP
    );
    CREATE TABLE IF NOT EXISTS exams(
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        name TEXT NOT NULL,
        class_id INTEGER NOT NULL,
        date TEXT,
        full_marks REAL DEFAULT 100,
        pass_line REAL DEFAULT 60,
        mode TEXT DEFAULT 'score' CHECK(mode IN ('score','level')),
        published INTEGER DEFAULT 0,
        operator TEXT,
        created_at TEXT DEFAULT CURRENT_TIMESTAMP
    );
    CREATE TABLE IF NOT EXISTS scores(
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        exam_id INTEGER NOT NULL,
        student_id INTEGER NOT NULL,
        subject TEXT NOT NULL,
        value REAL,
        level TEXT,
        UNIQUE(exam_id, student_id, subject)
    );
    CREATE TABLE IF NOT EXISTS attendance(
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        student_id INTEGER NOT NULL,
        class_id INTEGER NOT NULL,
        date TEXT NOT NULL,
        status TEXT NOT NULL CHECK(status IN ('出勤','迟到','请假','旷课')),
        note TEXT,
        operator TEXT,
        created_at TEXT DEFAULT CURRENT_TIMESTAMP,
        UNIQUE(student_id, date)
    );
    """)
    # 默认管理员
    row = c.execute("SELECT id FROM users WHERE username='admin'").fetchone()
    if not row:
        c.execute(
            "INSERT INTO users(username,password_hash,name,role) VALUES(?,?,?,?)",
            ("admin", hash_pw("admin123"), "系统管理员", "admin"),
        )
    db.commit()
    db.close()

# ---------------- 工具 ----------------

def hash_pw(pw: str) -> str:
    salt = secrets.token_hex(16)
    h = hashlib.pbkdf2_hmac("sha256", pw.encode(), salt.encode(), 60000).hex()
    return f"{salt}${h}"

def verify_pw(pw: str, stored: str) -> bool:
    try:
        salt, h = stored.split("$", 1)
        return hashlib.pbkdf2_hmac("sha256", pw.encode(), salt.encode(), 60000).hex() == h
    except Exception:
        return False

def log_action(action, detail=""):
    u = session.get("user") or {}
    db = get_db()
    db.execute(
        "INSERT INTO logs(user_id,username,action,detail,ip) VALUES(?,?,?,?,?)",
        (u.get("id"), u.get("username", "匿名"), action, detail, request.remote_addr),
    )
    db.commit()

def current_user():
    return session.get("user")

def login_required(f):
    @wraps(f)
    def wrapper(*a, **kw):
        if not current_user():
            return jsonify({"ok": False, "msg": "未登录"}), 401
        return f(*a, **kw)
    return wrapper

def admin_required(f):
    @wraps(f)
    def wrapper(*a, **kw):
        u = current_user()
        if not u:
            return jsonify({"ok": False, "msg": "未登录"}), 401
        if u["role"] != "admin":
            return jsonify({"ok": False, "msg": "仅管理员可操作"}), 403
        return f(*a, **kw)
    return wrapper

def accessible_class_ids(u):
    """当前用户可见的班级 id 列表；admin 返回 None 表示全部"""
    if u["role"] == "admin":
        return None
    db = get_db()
    ids = set()
    if u["role"] == "head_teacher":
        for r in db.execute("SELECT id FROM classes WHERE head_teacher_id=?", (u["id"],)):
            ids.add(r["id"])
    for r in db.execute("SELECT class_id FROM teacher_class WHERE teacher_id=?", (u["id"],)):
        ids.add(r["class_id"])
    return list(ids)

def mask_value(v):
    if not v:
        return v
    s = str(v)
    if len(s) <= 2:
        return s[0] + "*"
    if len(s) <= 6:
        return s[:1] + "*" * (len(s) - 2) + s[-1:]
    return s[:3] + "*" * (len(s) - 7) + s[-4:]

def student_to_dict(row, mask=False):
    d = dict(row)
    d["extra"] = json.loads(d.get("extra") or "{}")
    if mask:
        for f in SENSITIVE_FIELDS:
            if f in d and d[f]:
                d[f] = mask_value(d[f])
    return d

def gen_query_code(db):
    while True:
        code = "".join(secrets.choice("ABCDEFGHJKLMNPQRSTUVWXYZ23456789") for _ in range(8))
        if not db.execute("SELECT 1 FROM students WHERE query_code=?", (code,)).fetchone():
            return code

REQUIRED_FIELDS = ["student_no", "name"]

# ---------------- 页面 ----------------

@app.route("/")
def index():
    return send_from_directory(app.static_folder, "index.html")

@app.route("/query")
def query_page():
    return send_from_directory(app.static_folder, "query.html")

# ---------------- 认证 ----------------

@app.route("/api/login", methods=["POST"])
def login():
    data = request.get_json(force=True)
    username = (data.get("username") or "").strip()
    password = data.get("password") or ""
    db = get_db()
    row = db.execute("SELECT * FROM users WHERE username=?", (username,)).fetchone()
    if not row or not verify_pw(password, row["password_hash"]):
        return jsonify({"ok": False, "msg": "用户名或密码错误"}), 401
    session["user"] = {"id": row["id"], "username": row["username"], "name": row["name"], "role": row["role"]}
    log_action("登录", f"{row['name']} 登录系统")
    return jsonify({"ok": True, "user": session["user"]})

@app.route("/api/logout", methods=["POST"])
def logout():
    session.clear()
    return jsonify({"ok": True})

@app.route("/api/me")
def me():
    u = current_user()
    if not u:
        return jsonify({"ok": False}), 401
    return jsonify({"ok": True, "user": u})

@app.route("/api/change-password", methods=["POST"])
@login_required
def change_password():
    data = request.get_json(force=True)
    old, new = data.get("old") or "", data.get("new") or ""
    if len(new) < 6:
        return jsonify({"ok": False, "msg": "新密码至少 6 位"}), 400
    db = get_db()
    row = db.execute("SELECT * FROM users WHERE id=?", (current_user()["id"],)).fetchone()
    if not verify_pw(old, row["password_hash"]):
        return jsonify({"ok": False, "msg": "原密码错误"}), 400
    db.execute("UPDATE users SET password_hash=? WHERE id=?", (hash_pw(new), row["id"]))
    db.commit()
    log_action("修改密码")
    return jsonify({"ok": True})

# 敏感操作二次验证（导出敏感字段等）
@app.route("/api/verify-sensitive", methods=["POST"])
@login_required
def verify_sensitive():
    data = request.get_json(force=True)
    password = data.get("password") or ""
    purpose = data.get("purpose") or "导出敏感字段"
    db = get_db()
    row = db.execute("SELECT * FROM users WHERE id=?", (current_user()["id"],)).fetchone()
    if not verify_pw(password, row["password_hash"]):
        log_action("敏感验证失败", purpose)
        return jsonify({"ok": False, "msg": "密码错误"}), 403
    log_action("敏感操作验证", purpose)
    return jsonify({"ok": True})

# ---------------- 用户管理 ----------------

@app.route("/api/users", methods=["GET"])
@admin_required
def list_users():
    db = get_db()
    rows = db.execute("SELECT id,username,name,role,created_at FROM users ORDER BY id").fetchall()
    return jsonify({"ok": True, "users": [dict(r) for r in rows]})

@app.route("/api/users", methods=["POST"])
@admin_required
def create_user():
    data = request.get_json(force=True)
    username = (data.get("username") or "").strip()
    name = (data.get("name") or "").strip()
    role = data.get("role")
    password = data.get("password") or "123456"
    if role not in ("admin", "head_teacher", "teacher"):
        return jsonify({"ok": False, "msg": "角色不合法"}), 400
    if not username or not name:
        return jsonify({"ok": False, "msg": "用户名和姓名必填"}), 400
    db = get_db()
    try:
        db.execute(
            "INSERT INTO users(username,password_hash,name,role) VALUES(?,?,?,?)",
            (username, hash_pw(password), name, role),
        )
        db.commit()
    except sqlite3.IntegrityError:
        return jsonify({"ok": False, "msg": "用户名已存在"}), 400
    log_action("新建用户", f"{name}({username}) 角色:{role}")
    return jsonify({"ok": True})

@app.route("/api/users/<int:uid>", methods=["DELETE"])
@admin_required
def delete_user(uid):
    if uid == current_user()["id"]:
        return jsonify({"ok": False, "msg": "不能删除自己"}), 400
    db = get_db()
    row = db.execute("SELECT username FROM users WHERE id=?", (uid,)).fetchone()
    if not row:
        return jsonify({"ok": False, "msg": "用户不存在"}), 404
    db.execute("DELETE FROM teacher_class WHERE teacher_id=?", (uid,))
    db.execute("UPDATE classes SET head_teacher_id=NULL WHERE head_teacher_id=?", (uid,))
    db.execute("DELETE FROM users WHERE id=?", (uid,))
    db.commit()
    log_action("删除用户", row["username"])
    return jsonify({"ok": True})

@app.route("/api/users/<int:uid>/reset-password", methods=["POST"])
@admin_required
def reset_password(uid):
    data = request.get_json(force=True)
    new = data.get("password") or "123456"
    db = get_db()
    db.execute("UPDATE users SET password_hash=? WHERE id=?", (hash_pw(new), uid))
    db.commit()
    log_action("重置密码", f"用户ID {uid}")
    return jsonify({"ok": True})

# 教师任课分配
@app.route("/api/teacher-class", methods=["POST"])
@admin_required
def assign_teacher_class():
    data = request.get_json(force=True)
    tid, cid, subject = data.get("teacher_id"), data.get("class_id"), (data.get("subject") or "").strip()
    db = get_db()
    try:
        db.execute("INSERT INTO teacher_class(teacher_id,class_id,subject) VALUES(?,?,?)", (tid, cid, subject))
        db.commit()
    except sqlite3.IntegrityError:
        return jsonify({"ok": False, "msg": "该任课关系已存在"}), 400
    log_action("分配任课", f"教师{tid} -> 班级{cid} {subject}")
    return jsonify({"ok": True})

@app.route("/api/teacher-class/<int:tcid>", methods=["DELETE"])
@admin_required
def remove_teacher_class(tcid):
    db = get_db()
    db.execute("DELETE FROM teacher_class WHERE id=?", (tcid,))
    db.commit()
    log_action("移除任课", f"记录ID {tcid}")
    return jsonify({"ok": True})

@app.route("/api/teacher-class", methods=["GET"])
@admin_required
def list_teacher_class():
    db = get_db()
    rows = db.execute("""
        SELECT tc.id, tc.teacher_id, tc.class_id, tc.subject, u.name AS teacher_name, c.name AS class_name
        FROM teacher_class tc JOIN users u ON u.id=tc.teacher_id JOIN classes c ON c.id=tc.class_id
        ORDER BY tc.id
    """).fetchall()
    return jsonify({"ok": True, "items": [dict(r) for r in rows]})

# ---------------- 班级管理 ----------------

@app.route("/api/classes", methods=["GET"])
@login_required
def list_classes():
    u = current_user()
    db = get_db()
    ids = accessible_class_ids(u)
    sql = """
        SELECT c.*, u.name AS head_teacher_name,
        (SELECT COUNT(*) FROM students s WHERE s.class_id=c.id AND s.status IN ('在读','请假')) AS student_count
        FROM classes c LEFT JOIN users u ON u.id=c.head_teacher_id
    """
    params = []
    if ids is not None:
        if not ids:
            return jsonify({"ok": True, "classes": []})
        sql += " WHERE c.id IN (%s)" % ",".join("?" * len(ids))
        params = ids
    sql += " ORDER BY c.status, c.grade, c.name"
    rows = db.execute(sql, params).fetchall()
    return jsonify({"ok": True, "classes": [dict(r) for r in rows]})

@app.route("/api/classes", methods=["POST"])
@admin_required
def create_class():
    data = request.get_json(force=True)
    name = (data.get("name") or "").strip()
    grade = (data.get("grade") or "").strip()
    head_teacher_id = data.get("head_teacher_id") or None
    if not name:
        return jsonify({"ok": False, "msg": "班级名称必填"}), 400
    db = get_db()
    db.execute("INSERT INTO classes(name,grade,head_teacher_id) VALUES(?,?,?)", (name, grade, head_teacher_id))
    db.commit()
    log_action("创建班级", f"{grade} {name}")
    return jsonify({"ok": True})

@app.route("/api/classes/<int:cid>", methods=["PUT"])
@admin_required
def update_class(cid):
    data = request.get_json(force=True)
    db = get_db()
    row = db.execute("SELECT * FROM classes WHERE id=?", (cid,)).fetchone()
    if not row:
        return jsonify({"ok": False, "msg": "班级不存在"}), 404
    name = (data.get("name") or row["name"]).strip()
    grade = (data.get("grade") if data.get("grade") is not None else row["grade"])
    head_teacher_id = data.get("head_teacher_id", row["head_teacher_id"])
    status = data.get("status", row["status"])
    if status not in ("active", "archived"):
        return jsonify({"ok": False, "msg": "状态不合法"}), 400
    db.execute(
        "UPDATE classes SET name=?, grade=?, head_teacher_id=?, status=? WHERE id=?",
        (name, grade, head_teacher_id, status, cid),
    )
    db.commit()
    if status == "archived" and row["status"] != "archived":
        log_action("毕业归档", f"班级 {row['name']}")
    else:
        log_action("修改班级", f"班级 {name}")
    return jsonify({"ok": True})

# ---------------- 学生花名册 ----------------

def can_access_class(u, class_id):
    ids = accessible_class_ids(u)
    return ids is None or class_id in ids

@app.route("/api/students", methods=["GET"])
@login_required
def list_students():
    u = current_user()
    db = get_db()
    ids = accessible_class_ids(u)
    class_id = request.args.get("class_id", type=int)
    status = request.args.get("status")
    kw = (request.args.get("kw") or "").strip()

    sql = """
        SELECT s.*, c.name AS class_name, c.grade AS class_grade
        FROM students s LEFT JOIN classes c ON c.id=s.class_id WHERE 1=1
    """
    params = []
    if ids is not None:
        if not ids:
            return jsonify({"ok": True, "students": []})
        sql += " AND s.class_id IN (%s)" % ",".join("?" * len(ids))
        params += ids
    if class_id:
        sql += " AND s.class_id=?"; params.append(class_id)
    if status:
        sql += " AND s.status=?"; params.append(status)
    if kw:
        sql += " AND (s.name LIKE ? OR s.student_no LIKE ?)"
        params += [f"%{kw}%", f"%{kw}%"]
    sql += " ORDER BY c.grade, c.name, s.student_no"
    rows = db.execute(sql, params).fetchall()
    # 任课教师（非班主任）对敏感字段脱敏
    mask = u["role"] == "teacher"
    return jsonify({"ok": True, "students": [student_to_dict(r, mask=mask) for r in rows]})

def validate_student_payload(data, db, exclude_id=None):
    """返回 (errors:list, cleaned:dict)"""
    errors = []
    no = str(data.get("student_no") or "").strip()
    name = str(data.get("name") or "").strip()
    if not no:
        errors.append("学号不能为空")
    elif not re.match(r"^[A-Za-z0-9_-]{1,32}$", no):
        errors.append("学号仅支持字母/数字/-/_，不超过32位")
    if not name:
        errors.append("姓名不能为空")
    status = data.get("status") or "在读"
    if status not in STUDENT_STATUSES:
        errors.append("学生状态不合法")
    gender = data.get("gender") or ""
    if gender and gender not in ("男", "女"):
        errors.append("性别只能为 男/女")
    id_card = str(data.get("id_card") or "").strip()
    if id_card and not re.match(r"^[0-9Xx]{15,18}$", id_card):
        errors.append("身份证号格式不正确")
    phone = str(data.get("phone") or "").strip()
    if phone and not re.match(r"^[0-9\-+ ]{5,20}$", phone):
        errors.append("手机号格式不正确")
    if status == "转出" and not str(data.get("transfer_dest") or "").strip():
        errors.append("转出学生必须填写去向")
    # 学号唯一
    if no:
        q = "SELECT id FROM students WHERE student_no=?"
        p = [no]
        if exclude_id:
            q += " AND id!=?"; p.append(exclude_id)
        if db.execute(q, p).fetchone():
            errors.append(f"学号 {no} 已存在")
    cleaned = {
        "student_no": no, "name": name, "gender": gender or None,
        "birth": (data.get("birth") or "").strip() or None,
        "id_card": id_card or None, "phone": phone or None,
        "address": (data.get("address") or "").strip() or None,
        "parent_name": (data.get("parent_name") or "").strip() or None,
        "parent_phone": str(data.get("parent_phone") or "").strip() or None,
        "parent2_name": (data.get("parent2_name") or "").strip() or None,
        "parent2_phone": str(data.get("parent2_phone") or "").strip() or None,
        "school_status": (data.get("school_status") or "").strip() or None,
        "position": (data.get("position") or "").strip() or None,
        "status": status,
        "transfer_dest": (data.get("transfer_dest") or "").strip() or None,
        "extra": json.dumps(data.get("extra") or {}, ensure_ascii=False),
    }
    return errors, cleaned

@app.route("/api/students", methods=["POST"])
@login_required
def create_student():
    u = current_user()
    data = request.get_json(force=True)
    class_id = data.get("class_id")
    if not class_id:
        return jsonify({"ok": False, "msg": "必须选择班级"}), 400
    if u["role"] == "teacher":
        return jsonify({"ok": False, "msg": "任课教师无编辑权限"}), 403
    if not can_access_class(u, class_id):
        return jsonify({"ok": False, "msg": "无权操作该班级"}), 403
    db = get_db()
    errors, cleaned = validate_student_payload(data, db)
    if errors:
        return jsonify({"ok": False, "msg": "；".join(errors)}), 400
    cols = ",".join(cleaned.keys()) + ",class_id,query_code"
    placeholders = ",".join("?" * (len(cleaned) + 2))
    db.execute(
        f"INSERT INTO students({cols}) VALUES({placeholders})",
        list(cleaned.values()) + [class_id, gen_query_code(db)],
    )
    db.commit()
    log_action("新增学生", f"{cleaned['name']}({cleaned['student_no']})")
    return jsonify({"ok": True})

@app.route("/api/students/<int:sid>", methods=["PUT"])
@login_required
def update_student(sid):
    u = current_user()
    if u["role"] == "teacher":
        return jsonify({"ok": False, "msg": "任课教师无编辑权限"}), 403
    db = get_db()
    row = db.execute("SELECT * FROM students WHERE id=?", (sid,)).fetchone()
    if not row:
        return jsonify({"ok": False, "msg": "学生不存在"}), 404
    if not can_access_class(u, row["class_id"]):
        return jsonify({"ok": False, "msg": "无权操作该班级"}), 403
    data = request.get_json(force=True)
    errors, cleaned = validate_student_payload(data, db, exclude_id=sid)
    if errors:
        return jsonify({"ok": False, "msg": "；".join(errors)}), 400
    sets = ",".join(f"{k}=?" for k in cleaned.keys()) + ",updated_at=CURRENT_TIMESTAMP"
    db.execute(f"UPDATE students SET {sets} WHERE id=?", list(cleaned.values()) + [sid])
    db.commit()
    log_action("修改学生", f"{cleaned['name']}({cleaned['student_no']})")
    return jsonify({"ok": True})

@app.route("/api/students/<int:sid>", methods=["DELETE"])
@login_required
def delete_student(sid):
    return _delete_students([sid])

@app.route("/api/students/batch-delete", methods=["POST"])
@login_required
def batch_delete_students():
    data = request.get_json(force=True)
    ids = data.get("ids") or []
    if not ids:
        return jsonify({"ok": False, "msg": "未选择学生"}), 400
    return _delete_students(ids)

def _delete_students(ids):
    u = current_user()
    if u["role"] == "teacher":
        return jsonify({"ok": False, "msg": "任课教师无编辑权限"}), 403
    db = get_db()
    names = []
    for sid in ids:
        row = db.execute("SELECT * FROM students WHERE id=?", (sid,)).fetchone()
        if not row:
            continue
        if not can_access_class(u, row["class_id"]):
            return jsonify({"ok": False, "msg": f"无权删除 {row['name']} 所在班级的学生"}), 403
        names.append(f"{row['name']}({row['student_no']})")
        db.execute("DELETE FROM students WHERE id=?", (sid,))
    db.commit()
    log_action("删除学生", f"共{len(names)}人: " + "、".join(names[:20]))
    return jsonify({"ok": True, "deleted": len(names)})

# 调班（单个/批量）
@app.route("/api/students/transfer", methods=["POST"])
@login_required
def transfer_students():
    u = current_user()
    if u["role"] == "teacher":
        return jsonify({"ok": False, "msg": "任课教师无编辑权限"}), 403
    data = request.get_json(force=True)
    ids = data.get("ids") or []
    to_class_id = data.get("to_class_id")
    reason = (data.get("reason") or "").strip()
    if not ids or not to_class_id:
        return jsonify({"ok": False, "msg": "参数不完整"}), 400
    db = get_db()
    target = db.execute("SELECT * FROM classes WHERE id=?", (to_class_id,)).fetchone()
    if not target or target["status"] != "active":
        return jsonify({"ok": False, "msg": "目标班级不存在或已归档"}), 400
    if not can_access_class(u, to_class_id):
        return jsonify({"ok": False, "msg": "无权调入目标班级"}), 403
    moved = []
    for sid in ids:
        row = db.execute("SELECT s.*, c.name AS from_name FROM students s LEFT JOIN classes c ON c.id=s.class_id WHERE s.id=?", (sid,)).fetchone()
        if not row:
            continue
        if not can_access_class(u, row["class_id"]):
            return jsonify({"ok": False, "msg": f"无权调出 {row['name']} 所在班级"}), 403
        if row["class_id"] == to_class_id:
            continue
        db.execute("UPDATE students SET class_id=?, updated_at=CURRENT_TIMESTAMP WHERE id=?", (to_class_id, sid))
        db.execute(
            "INSERT INTO transfers(student_id,student_name,from_class_id,from_class_name,to_class_id,to_class_name,reason,operator) VALUES(?,?,?,?,?,?,?,?)",
            (sid, row["name"], row["class_id"], row["from_name"], to_class_id, target["name"], reason, u["name"]),
        )
        moved.append(row["name"])
    db.commit()
    log_action("学生调班", f"{len(moved)}人调入 {target['name']}: " + "、".join(moved[:20]))
    return jsonify({"ok": True, "moved": len(moved)})

@app.route("/api/transfers", methods=["GET"])
@login_required
def list_transfers():
    u = current_user()
    db = get_db()
    ids = accessible_class_ids(u)
    sql = "SELECT * FROM transfers"
    params = []
    if ids is not None:
        if not ids:
            return jsonify({"ok": True, "items": []})
        ph = ",".join("?" * len(ids))
        sql += f" WHERE from_class_id IN ({ph}) OR to_class_id IN ({ph})"
        params = ids + ids
    sql += " ORDER BY id DESC LIMIT 500"
    rows = db.execute(sql, params).fetchall()
    return jsonify({"ok": True, "items": [dict(r) for r in rows]})

# Excel 批量导入（前端解析后传 JSON）
@app.route("/api/students/import", methods=["POST"])
@login_required
def import_students():
    u = current_user()
    if u["role"] == "teacher":
        return jsonify({"ok": False, "msg": "任课教师无编辑权限"}), 403
    data = request.get_json(force=True)
    class_id = data.get("class_id")
    rows = data.get("rows") or []
    mode = data.get("mode") or "skip"  # skip=跳过错误行导入有效行, all=全部正确才导入
    if not class_id:
        return jsonify({"ok": False, "msg": "必须选择目标班级"}), 400
    if not can_access_class(u, class_id):
        return jsonify({"ok": False, "msg": "无权操作该班级"}), 403
    if not rows or len(rows) > 2000:
        return jsonify({"ok": False, "msg": "导入行数为空或超过 2000 行"}), 400
    db = get_db()
    results = []      # 每行结果
    valid = []
    seen_nos = set()
    for i, raw in enumerate(rows, start=2):  # Excel 第1行是表头
        row_errors, cleaned = validate_student_payload(raw, db)
        no = cleaned.get("student_no")
        if no and no in seen_nos:
            row_errors.append(f"学号 {no} 在文件内重复")
        if no:
            seen_nos.add(no)
        if row_errors:
            results.append({"row": i, "name": raw.get("name") or "", "student_no": no, "ok": False, "errors": row_errors})
        else:
            results.append({"row": i, "name": cleaned["name"], "student_no": no, "ok": True, "errors": []})
            valid.append(cleaned)
    err_count = sum(1 for r in results if not r["ok"])
    imported = 0
    if mode == "all" and err_count > 0:
        log_action("导入学生(失败)", f"校验未通过，{err_count} 行错误，未导入")
        return jsonify({"ok": False, "msg": f"存在 {err_count} 行错误，按设置未导入任何数据", "results": results, "imported": 0})
    for cleaned in valid:
        cols = ",".join(cleaned.keys()) + ",class_id,query_code"
        placeholders = ",".join("?" * (len(cleaned) + 2))
        db.execute(f"INSERT INTO students({cols}) VALUES({placeholders})",
                   list(cleaned.values()) + [class_id, gen_query_code(db)])
        imported += 1
    db.commit()
    log_action("导入学生", f"成功 {imported} 行，失败 {err_count} 行")
    return jsonify({"ok": True, "imported": imported, "failed": err_count, "results": results})

# 自定义字段
@app.route("/api/custom-fields", methods=["GET"])
@login_required
def list_custom_fields():
    db = get_db()
    rows = db.execute("SELECT * FROM custom_fields ORDER BY id").fetchall()
    return jsonify({"ok": True, "fields": [dict(r) for r in rows]})

@app.route("/api/custom-fields", methods=["POST"])
@admin_required
def add_custom_field():
    data = request.get_json(force=True)
    label = (data.get("label") or "").strip()
    if not label or len(label) > 20:
        return jsonify({"ok": False, "msg": "字段名必填且不超过20字"}), 400
    db = get_db()
    try:
        db.execute("INSERT INTO custom_fields(label) VALUES(?)", (label,))
        db.commit()
    except sqlite3.IntegrityError:
        return jsonify({"ok": False, "msg": "字段已存在"}), 400
    log_action("新增自定义字段", label)
    return jsonify({"ok": True})

@app.route("/api/custom-fields/<int:fid>", methods=["DELETE"])
@admin_required
def del_custom_field(fid):
    db = get_db()
    db.execute("DELETE FROM custom_fields WHERE id=?", (fid,))
    db.commit()
    log_action("删除自定义字段", f"ID {fid}")
    return jsonify({"ok": True})

# ---------------- 快照 ----------------

@app.route("/api/snapshots", methods=["POST"])
@login_required
def create_snapshot():
    u = current_user()
    data = request.get_json(force=True)
    class_id = data.get("class_id")
    semester = (data.get("semester") or "").strip()
    if not semester:
        semester = datetime.datetime.now().strftime("%Y-%m") + " 学期末"
    db = get_db()
    ids = accessible_class_ids(u)
    classes_q = "SELECT * FROM classes WHERE status='active'"
    params = []
    if class_id:
        classes_q += " AND id=?"; params.append(class_id)
    if ids is not None:
        if not ids:
            return jsonify({"ok": False, "msg": "没有可见班级"}), 400
        classes_q += " AND id IN (%s)" % ",".join("?" * len(ids)); params += ids
    classes = db.execute(classes_q, params).fetchall()
    if not classes:
        return jsonify({"ok": False, "msg": "没有可快照的班级"}), 400
    for c in classes:
        students = db.execute(
            "SELECT student_no,name,gender,status,position FROM students WHERE class_id=? ORDER BY student_no",
            (c["id"],),
        ).fetchall()
        payload = {
            "class_id": c["id"], "class_name": c["name"], "grade": c["grade"],
            "semester": semester,
            "students": [dict(s) for s in students],
        }
        db.execute(
            "INSERT INTO snapshots(class_id,class_name,semester,data,operator) VALUES(?,?,?,?,?)",
            (c["id"], c["name"], semester, json.dumps(payload, ensure_ascii=False), u["name"]),
        )
    db.commit()
    log_action("生成快照", f"{semester}，{len(classes)} 个班级")
    return jsonify({"ok": True, "count": len(classes)})

@app.route("/api/snapshots", methods=["GET"])
@login_required
def list_snapshots():
    db = get_db()
    rows = db.execute(
        "SELECT id,class_id,class_name,semester,operator,created_at FROM snapshots ORDER BY id DESC LIMIT 200"
    ).fetchall()
    return jsonify({"ok": True, "items": [dict(r) for r in rows]})

@app.route("/api/snapshots/<int:sid>", methods=["GET"])
@login_required
def get_snapshot(sid):
    db = get_db()
    row = db.execute("SELECT * FROM snapshots WHERE id=?", (sid,)).fetchone()
    if not row:
        return jsonify({"ok": False, "msg": "快照不存在"}), 404
    d = dict(row)
    d["data"] = json.loads(d["data"])
    return jsonify({"ok": True, "snapshot": d})

# ---------------- 统计 ----------------

@app.route("/api/stats/overview", methods=["GET"])
@login_required
def stats_overview():
    u = current_user()
    db = get_db()
    ids = accessible_class_ids(u)
    where, params = "", []
    if ids is not None:
        if not ids:
            return jsonify({"ok": True, "stats": {"total": 0, "by_status": [], "gender": [], "by_class": [], "contact_rate": 0}})
        where = " WHERE class_id IN (%s)" % ",".join("?" * len(ids))
        params = ids
    total = db.execute(f"SELECT COUNT(*) c FROM students{where}", params).fetchone()["c"]
    by_status = [dict(r) for r in db.execute(
        f"SELECT status, COUNT(*) c FROM students{where} GROUP BY status", params).fetchall()]
    gender = [dict(r) for r in db.execute(
        f"SELECT COALESCE(gender,'未填') gender, COUNT(*) c FROM students{where} GROUP BY gender", params).fetchall()]
    cls_where = where.replace("class_id", "s.class_id") if where else ""
    by_class = [dict(r) for r in db.execute(f"""
        SELECT c.name, c.grade, COUNT(s.id) c FROM classes c
        LEFT JOIN students s ON s.class_id=c.id AND s.status IN ('在读','请假')
        {"WHERE c.id IN (%s)" % ",".join("?"*len(ids)) if ids is not None else ""}
        GROUP BY c.id ORDER BY c.grade, c.name
    """, ids if ids is not None else []).fetchall()]
    contact_ok = db.execute(
        f"SELECT COUNT(*) c FROM students{where}{' AND' if where else ' WHERE'} parent_phone IS NOT NULL AND parent_phone!=''",
        params).fetchone()["c"]
    contact_rate = round(contact_ok * 100.0 / total, 1) if total else 0
    return jsonify({"ok": True, "stats": {
        "total": total, "by_status": by_status, "gender": gender,
        "by_class": by_class, "contact_rate": contact_rate,
    }})

# ---------------- 日志 ----------------

@app.route("/api/logs", methods=["GET"])
@login_required
def list_logs():
    u = current_user()
    if u["role"] != "admin":
        return jsonify({"ok": False, "msg": "仅管理员可查看日志"}), 403
    db = get_db()
    kw = (request.args.get("kw") or "").strip()
    sql = "SELECT * FROM logs"
    params = []
    if kw:
        sql += " WHERE action LIKE ? OR detail LIKE ? OR username LIKE ?"
        params = [f"%{kw}%"] * 3
    sql += " ORDER BY id DESC LIMIT 500"
    rows = db.execute(sql, params).fetchall()
    return jsonify({"ok": True, "logs": [dict(r) for r in rows]})

# ---------------- 家长免登录查询 ----------------

@app.route("/api/query", methods=["POST"])
def parent_query():
    data = request.get_json(force=True)
    code = (data.get("code") or "").strip().upper()
    if not code:
        return jsonify({"ok": False, "msg": "请输入查询码"}), 400
    db = get_db()
    row = db.execute("""
        SELECT s.id, s.class_id, s.student_no, s.name, s.gender, s.status, s.position, s.birth,
               c.name AS class_name, c.grade AS class_grade, u.name AS head_teacher_name
        FROM students s
        LEFT JOIN classes c ON c.id=s.class_id
        LEFT JOIN users u ON u.id=c.head_teacher_id
        WHERE s.query_code=?
    """, (code,)).fetchone()
    if not row:
        return jsonify({"ok": False, "msg": "查询码无效，请核对后重试"}), 404
    db2 = get_db()
    db2.execute("INSERT INTO logs(user_id,username,action,detail,ip) VALUES(NULL,?,?,?,?)",
                ("家长", "家长查询", f"查询码 {code[:2]}**** 查询了 {row['name']}", request.remote_addr))
    db2.commit()
    student = dict(row)
    student_id = row["id"]
    # 已发布成绩（仅本人，不公开排名/比较）
    exams = db.execute(
        "SELECT id,name,mode,date FROM exams WHERE class_id=? AND published=1 ORDER BY date DESC, id DESC",
        (row["class_id"],),
    ).fetchall()
    grades = []
    for ex in exams:
        sc = db.execute(
            "SELECT subject, value, level FROM scores WHERE exam_id=? AND student_id=?", (ex["id"], student_id)
        ).fetchall()
        grades.append({"exam": ex["name"], "date": ex["date"], "mode": ex["mode"], "scores": [dict(x) for x in sc]})
    # 近 30 天考勤概况
    att = db.execute(
        "SELECT status, COUNT(*) c FROM attendance WHERE student_id=? AND date>=date('now','-30 days') GROUP BY status",
        (student_id,),
    ).fetchall()
    attendance = {r["status"]: r["c"] for r in att}
    return jsonify({"ok": True, "student": student, "grades": grades, "attendance": attendance})

# ---------------- 成绩管理 ----------------

def can_manage_class(u, class_id):
    if u["role"] == "admin":
        return True
    if u["role"] == "head_teacher":
        r = get_db().execute("SELECT 1 FROM classes WHERE id=? AND head_teacher_id=?", (class_id, u["id"])).fetchone()
        return bool(r)
    return False

@app.route("/api/exams", methods=["GET"])
@login_required
def list_exams():
    u = current_user()
    ids = accessible_class_ids(u)
    class_id = request.args.get("class_id", type=int)
    sql = """SELECT e.*, c.name AS class_name,
        (SELECT COUNT(*) FROM scores sc WHERE sc.exam_id=e.id) AS score_count
        FROM exams e JOIN classes c ON c.id=e.class_id"""
    params, where = [], []
    if ids is not None:
        if not ids:
            return jsonify({"ok": True, "exams": []})
        where.append("e.class_id IN (%s)" % ",".join("?" * len(ids))); params += ids
    if class_id:
        where.append("e.class_id=?"); params.append(class_id)
    if where:
        sql += " WHERE " + " AND ".join(where)
    sql += " ORDER BY e.date DESC, e.id DESC"
    rows = get_db().execute(sql, params).fetchall()
    return jsonify({"ok": True, "exams": [dict(r) for r in rows]})

@app.route("/api/exams", methods=["POST"])
@login_required
def create_exam():
    u = current_user()
    data = request.get_json(force=True)
    name = (data.get("name") or "").strip()
    class_id = data.get("class_id")
    if not name or not class_id:
        return jsonify({"ok": False, "msg": "名称与班级必填"}), 400
    if not can_access_class(u, class_id):
        return jsonify({"ok": False, "msg": "无权操作该班级"}), 403
    if not can_manage_class(u, class_id):
        return jsonify({"ok": False, "msg": "仅班主任/管理员可创建考试"}), 403
    mode = data.get("mode") or "score"
    if mode not in ("score", "level"):
        return jsonify({"ok": False, "msg": "计分方式不合法"}), 400
    date = data.get("date") or datetime.date.today().isoformat()
    db = get_db()
    cur = db.execute(
        "INSERT INTO exams(name,class_id,date,full_marks,pass_line,mode,operator) VALUES(?,?,?,?,?,?,?)",
        (name, class_id, date, float(data.get("full_marks") or 100), float(data.get("pass_line") or 60), mode, u["name"]),
    )
    db.commit()
    log_action("新建考试", f"{name}（{mode}）")
    return jsonify({"ok": True, "id": cur.lastrowid})

@app.route("/api/exams/<int:eid>", methods=["GET"])
@login_required
def exam_detail(eid):
    u = current_user()
    db = get_db()
    ex = db.execute("SELECT * FROM exams WHERE id=?", (eid,)).fetchone()
    if not ex:
        return jsonify({"ok": False, "msg": "考试不存在"}), 404
    if not can_access_class(u, ex["class_id"]):
        return jsonify({"ok": False, "msg": "无权查看该班级"}), 403
    students = db.execute(
        "SELECT id,student_no,name,status FROM students WHERE class_id=? AND status IN ('在读','请假') ORDER BY student_no",
        (ex["class_id"],),
    ).fetchall()
    scores = db.execute("SELECT student_id,subject,value,level FROM scores WHERE exam_id=?", (eid,)).fetchall()
    grid, subjects = {}, set()
    for s in scores:
        grid.setdefault(s["student_id"], {})[s["subject"]] = {"value": s["value"], "level": s["level"]}
        subjects.add(s["subject"])
    return jsonify({"ok": True, "exam": dict(ex), "students": [dict(x) for x in students],
                    "subjects": sorted(subjects), "grid": grid})

@app.route("/api/exams/<int:eid>/scores", methods=["POST"])
@login_required
def save_scores(eid):
    u = current_user()
    db = get_db()
    ex = db.execute("SELECT * FROM exams WHERE id=?", (eid,)).fetchone()
    if not ex:
        return jsonify({"ok": False, "msg": "考试不存在"}), 404
    if not can_manage_class(u, ex["class_id"]):
        return jsonify({"ok": False, "msg": "仅班主任/管理员可录入"}), 403
    rows = (request.get_json(force=True).get("rows") or [])
    for r in rows:
        sid = r.get("student_id")
        subj = (r.get("subject") or "").strip()
        if not sid or not subj:
            continue
        if ex["mode"] == "score":
            try:
                val = float(r.get("value")) if r.get("value") not in (None, "") else None
            except (TypeError, ValueError):
                val = None
            lvl = None
        else:
            val = None
            lvl = (r.get("level") or "").strip() or None
        db.execute(
            "INSERT INTO scores(exam_id,student_id,subject,value,level) VALUES(?,?,?,?,?) "
            "ON CONFLICT(exam_id,student_id,subject) DO UPDATE SET value=excluded.value, level=excluded.level",
            (eid, sid, subj, val, lvl),
        )
    db.commit()
    log_action("录入成绩", f"{ex['name']} 共 {len(rows)} 条")
    return jsonify({"ok": True})

@app.route("/api/exams/<int:eid>/publish", methods=["PUT"])
@login_required
def publish_exam(eid):
    u = current_user()
    db = get_db()
    ex = db.execute("SELECT * FROM exams WHERE id=?", (eid,)).fetchone()
    if not ex:
        return jsonify({"ok": False, "msg": "考试不存在"}), 404
    if not can_manage_class(u, ex["class_id"]):
        return jsonify({"ok": False, "msg": "仅班主任/管理员可操作"}), 403
    published = 1 if (request.get_json(force=True).get("published")) else 0
    db.execute("UPDATE exams SET published=? WHERE id=?", (published, eid))
    db.commit()
    log_action("成绩发布" if published else "取消成绩发布", ex["name"])
    return jsonify({"ok": True})

@app.route("/api/exams/<int:eid>", methods=["DELETE"])
@login_required
def delete_exam(eid):
    u = current_user()
    db = get_db()
    ex = db.execute("SELECT * FROM exams WHERE id=?", (eid,)).fetchone()
    if not ex:
        return jsonify({"ok": False, "msg": "考试不存在"}), 404
    if not can_manage_class(u, ex["class_id"]):
        return jsonify({"ok": False, "msg": "仅班主任/管理员可操作"}), 403
    db.execute("DELETE FROM scores WHERE exam_id=?", (eid,))
    db.execute("DELETE FROM exams WHERE id=?", (eid,))
    db.commit()
    log_action("删除考试", ex["name"])
    return jsonify({"ok": True})

@app.route("/api/exams/<int:eid>/analysis", methods=["GET"])
@login_required
def exam_analysis(eid):
    u = current_user()
    db = get_db()
    ex = db.execute("SELECT * FROM exams WHERE id=?", (eid,)).fetchone()
    if not ex:
        return jsonify({"ok": False, "msg": "考试不存在"}), 404
    if not can_access_class(u, ex["class_id"]):
        return jsonify({"ok": False, "msg": "无权查看"}), 403
    students = db.execute(
        "SELECT id,name FROM students WHERE class_id=? AND status IN ('在读','请假')", (ex["class_id"],)
    ).fetchall()
    scores = db.execute("SELECT student_id,subject,value,level FROM scores WHERE exam_id=?", (eid,)).fetchall()
    sm, subjects = {}, set()
    for s in scores:
        sm.setdefault(s["student_id"], {})[s["subject"]] = {"value": s["value"], "level": s["level"]}
        subjects.add(s["subject"])
    subjects = sorted(subjects)
    full, passl = ex["full_marks"], ex["pass_line"]
    level_pts = {"优": 95, "良": 85, "中": 75, "及格": 60, "不及格": 40, "": 0}
    ranking = []
    for st in students:
        subj = sm.get(st["id"], {})
        if ex["mode"] == "score":
            vals = [v["value"] for v in subj.values() if v["value"] is not None]
            total = sum(vals) if vals else None
            avg = round(total / len(vals), 1) if vals else None
        else:
            pts = [level_pts.get(v["level"], 0) for v in subj.values() if v["level"]]
            total = sum(pts) if pts else None
            avg = round(total / len(pts), 1) if pts else None
        ranking.append({"id": st["id"], "name": st["name"], "total": total, "avg": avg, "subs": subj})
    ranking.sort(key=lambda x: (x["total"] if x["total"] is not None else -1), reverse=True)
    for i, r in enumerate(ranking, 1):
        r["rank"] = i
    srates = []
    for subj in subjects:
        vals = [sm[sid][subj]["value"] for sid in sm if subj in sm[sid] and sm[sid][subj]["value"] is not None]
        cnt = len(vals)
        if cnt:
            srates.append({
                "subject": subj, "avg": round(sum(vals) / cnt, 1),
                "excellent": round(sum(1 for v in vals if v >= full * 0.85) / cnt * 100, 1),
                "passed": round(sum(1 for v in vals if v >= passl) / cnt * 100, 1),
                "low": round(sum(1 for v in vals if v < passl) / cnt * 100, 1), "count": cnt,
            })
        else:
            srates.append({"subject": subj, "avg": None, "excellent": 0, "passed": 0, "low": 0, "count": 0})
    bias, critical = [], []
    for r in ranking:
        subs = r["subs"]
        if ex["mode"] == "score":
            vals = [v["value"] for v in subs.values() if v["value"] is not None]
            if len(vals) >= 2 and max(vals) - min(vals) >= 30:
                bias.append(r["name"])
            if r["avg"] is not None and passl <= r["avg"] <= passl + 10:
                critical.append(r["name"])
        else:
            lv = [level_pts.get(v["level"], 0) for v in subs.values() if v["level"]]
            if len(lv) >= 2 and max(lv) - min(lv) >= 30:
                bias.append(r["name"])
            if r["avg"] is not None and passl <= r["avg"] <= passl + 10:
                critical.append(r["name"])
    valid = [r["avg"] for r in ranking if r["avg"] is not None]
    class_avg = round(sum(valid) / len(valid), 1) if valid else None
    return jsonify({"ok": True, "analysis": {
        "ranking": ranking, "subject_rates": srates, "bias": bias, "critical": critical,
        "class_avg": class_avg, "mode": ex["mode"], "full": full, "pass": passl,
    }})

# ---------------- 考勤管理 ----------------

@app.route("/api/attendance", methods=["GET"])
@login_required
def list_attendance():
    u = current_user()
    ids = accessible_class_ids(u)
    class_id = request.args.get("class_id", type=int)
    month = request.args.get("month") or datetime.date.today().strftime("%Y-%m")
    if not class_id:
        return jsonify({"ok": False, "msg": "请选择班级"}), 400
    if not can_access_class(u, class_id):
        return jsonify({"ok": False, "msg": "无权查看该班级"}), 403
    y, m = month.split("-")
    last = calendar.monthrange(int(y), int(m))[1]
    db = get_db()
    students = db.execute(
        "SELECT id,student_no,name,status FROM students WHERE class_id=? AND status IN ('在读','请假') ORDER BY student_no",
        (class_id,),
    ).fetchall()
    recs = db.execute(
        "SELECT student_id,substr(date,9,2) AS d,status,note FROM attendance WHERE class_id=? AND date LIKE ?",
        (class_id, month + "%"),
    ).fetchall()
    grid = {}
    for r in recs:
        grid.setdefault(r["student_id"], {})[r["d"]] = {"status": r["status"], "note": r["note"]}
    days = [f"{d:02d}" for d in range(1, last + 1)]
    return jsonify({"ok": True, "students": [dict(x) for x in students], "days": days, "grid": grid, "month": month})

@app.route("/api/attendance", methods=["POST"])
@login_required
def mark_attendance():
    u = current_user()
    data = request.get_json(force=True)
    class_id = data.get("class_id")
    date = (data.get("date") or "").strip()
    if not class_id or not date:
        return jsonify({"ok": False, "msg": "班级与日期必填"}), 400
    if not can_manage_class(u, class_id):
        return jsonify({"ok": False, "msg": "仅班主任/管理员可登记"}), 403
    rows = data.get("rows") or []
    db = get_db()
    for r in rows:
        sid = r.get("student_id")
        st = (r.get("status") or "出勤")
        if st not in ("出勤", "迟到", "请假", "旷课") or not sid:
            continue
        db.execute(
            "INSERT INTO attendance(student_id,class_id,date,status,note,operator) VALUES(?,?,?,?,?,?) "
            "ON CONFLICT(student_id,date) DO UPDATE SET status=excluded.status, note=excluded.note, operator=excluded.operator",
            (sid, class_id, date, st, r.get("note") or "", u["name"]),
        )
    db.commit()
    log_action("登记考勤", f"{date} 共 {len(rows)} 人")
    return jsonify({"ok": True})

@app.route("/api/attendance/stats", methods=["GET"])
@login_required
def attendance_stats():
    u = current_user()
    class_id = request.args.get("class_id", type=int)
    month = request.args.get("month")
    if not class_id or not month:
        return jsonify({"ok": False, "msg": "请选择班级与月份"}), 400
    if not can_access_class(u, class_id):
        return jsonify({"ok": False, "msg": "无权查看该班级"}), 403
    db = get_db()
    students = db.execute(
        "SELECT id,name FROM students WHERE class_id=? AND status IN ('在读','请假')", (class_id,)
    ).fetchall()
    recs = db.execute(
        "SELECT student_id,status FROM attendance WHERE class_id=? AND date LIKE ?", (class_id, month + "%")
    ).fetchall()
    per = {s["id"]: {"name": s["name"], "present": 0, "absent": 0, "total": 0, "detail": {}} for s in students}
    for r in recs:
        p = per.get(r["student_id"])
        if not p:
            continue
        p["detail"][r["status"]] = p["detail"].get(r["status"], 0) + 1
        p["total"] += 1
        p["present"] += 1 if r["status"] in ("出勤", "迟到") else 0
        p["absent"] += 1 if r["status"] in ("请假", "旷课") else 0
    for p in per.values():
        p["rate"] = round(p["present"] / p["total"] * 100, 1) if p["total"] else None
    class_present = sum(p["present"] for p in per.values())
    class_total = sum(p["total"] for p in per.values())
    class_rate = round(class_present / class_total * 100, 1) if class_total else None
    return jsonify({"ok": True, "per": list(per.values()), "class_rate": class_rate})

# ---------------- 启动 ----------------

init_db()

if __name__ == "__main__":
    import socket
    ip = "127.0.0.1"
    try:
        s = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
        s.connect(("8.8.8.8", 80))
        ip = s.getsockname()[0]
        s.close()
    except Exception:
        pass
    print("=" * 50)
    print("  班级管理系统已启动")
    print(f"  本机访问:   http://127.0.0.1:8000")
    print(f"  局域网访问: http://{ip}:8000")
    print(f"  家长查询页: http://{ip}:8000/query")
    print("  默认管理员: admin / admin123 （请尽快修改）")
    print("=" * 50)
    app.run(host="0.0.0.0", port=8000, debug=False)
