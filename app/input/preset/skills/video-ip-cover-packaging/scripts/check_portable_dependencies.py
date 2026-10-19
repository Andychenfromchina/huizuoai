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
print(json.dumps({"status":"DEPENDENCIES_MATCH_NOT_RENDER_QC" if ok else "COVER_DEPENDENCIES_UNAVAILABLE","message":"依赖已匹配，尚未进行封面渲染验收" if ok else "默认封面暂不可用：请在目标机合法提供指定SHA的庞门正道3.12字体到 ~/Library/Fonts/PangMenZhengDao-BiaoTiTi.ttf，并核对系统Hiragino与Python/Pillow。不会自动下载、替代字体或改变标题位置。安装和其他功能不受此预检阻止。","checks":checks,"pillow":pillow,"download_performed":False,"fallback_performed":False},ensure_ascii=False))
sys.exit(0 if ok else 2)
