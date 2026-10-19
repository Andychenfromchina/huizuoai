#!/usr/bin/env python3
import hashlib,json,os,sys
from pathlib import Path
profile_path=Path(__file__).resolve().parents[1]/"references/default-cover-style.json"
p=json.loads(profile_path.read_text())
checks=[]
for key,spec in [("renderer",p["renderer"]),("title_font",p["fonts"]["title"]),("subtitle_font",p["fonts"]["subtitle"])]:
 path=Path(spec["path"]).expanduser()
 if not path.is_absolute(): path=(profile_path.parent/path).resolve()
 try:
  actual=hashlib.sha256(path.read_bytes()).hexdigest()
  state="MATCH" if actual==spec["sha256"] else "SHA_MISMATCH"
 except (OSError,PermissionError): state="MISSING_OR_UNREADABLE"
 checks.append({"id":key,"path":str(path),"status":state,"expected_sha256":spec["sha256"]})
try:
 import PIL
 pillow="AVAILABLE"
except ImportError: pillow="MISSING"
ok=all(x["status"]=="MATCH" for x in checks) and pillow=="AVAILABLE"
print(json.dumps({"status":"DEPENDENCIES_MATCH_NOT_RENDER_QC" if ok else "COVER_DEPENDENCIES_UNAVAILABLE","message":"依赖已匹配，尚未进行封面渲染验收" if ok else "默认封面依赖不匹配：按下方checks核对固定样式声明中的字体路径与SHA（标题字体随包分发，副标题字体为系统字体），并由固定draw.py入口使用随包Python 3.9及同包Pillow。不安装Python或字体、不下载、不替代字形；目标机可用性需独立核对。","checks":checks,"pillow":pillow,"download_performed":False,"fallback_performed":False},ensure_ascii=False))
sys.exit(0 if ok else 2)
