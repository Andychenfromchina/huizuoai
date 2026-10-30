"""Original work cover revision: validate uploaded PNG, preserve pixels and editable project."""
from pathlib import Path
import json,re,stat
from PIL import Image
from render_settings import checked,sha

def validate_edited_cover(request):
    edited=request["content"]["editedCover"]
    snapshot=request["snapshot"]
    if not isinstance(edited,dict) or set(edited)!={"image","project","binding"}:
        raise ValueError("COVER_BINDING_INVALID")
    b=edited["binding"]
    if not isinstance(b,dict) or set(b)!={"ownerEpoch","sessionId","taskId","workId","workVersion","draftId","draftVersion","sourceSha256","target","canvas"}:
        raise ValueError("COVER_BINDING_INVALID")
    target={"kind":"cover",**b["target"]}
    if (request["mode"]!="final" or snapshot["targets"]!=[target]
        or any(request.get(k) is not None for k in ("editing","clip","subtitleRevision","subtitleDisplay"))
        or any(snapshot.get(k) is not None for k in ("dialoguePlan","composition"))
        or any(b[k]!=snapshot[k] for k in ("sessionId","taskId","workId"))
        or type(b["workVersion"])is not int or not 0<b["workVersion"]<snapshot["version"]
        or snapshot["draftRefs"]!=[{"draftId":b["draftId"],"version":b["draftVersion"]}]
        or not re.fullmatch("[a-f0-9]{64}",b["sourceSha256"])
        or snapshot["styles"]["covers"][target["platform"]][target["orientation"]]["canvas"]!=b["canvas"]):
        raise ValueError("COVER_BINDING_INVALID")
    if any(type(b["canvas"].get(k))is not int or not 1<=b["canvas"][k]<=4096 for k in ("width","height")):
        raise ValueError("COVER_CANVAS_INVALID")
    return edited,target

def render_edited_cover(request,root,command):
    edited,target=validate_edited_cover(request);binding=edited["binding"]
    image,project=checked(edited["image"]),checked(edited["project"])
    if image.stat().st_size>8*1024*1024 or project.stat().st_size>16*1024*1024:
        raise ValueError("COVER_UPLOAD_INVALID")
    envelope=json.loads(project.read_text(encoding="utf-8"))
    if (set(envelope)!={"schemaVersion","binding","imageSha256","project"} or envelope["schemaVersion"]!=1
        or envelope["binding"]!=binding or envelope["imageSha256"]!=edited["image"]["sha256"]):
        raise ValueError("COVER_PROJECT_BINDING_INVALID")
    with Image.open(image)as pixels:
        pixels.load()
        if pixels.format!="PNG" or getattr(pixels,"n_frames",1)!=1 or pixels.size!=(binding["canvas"]["width"],binding["canvas"]["height"]):
            raise ValueError("COVER_IMAGE_BINDING_INVALID")
    executable=Path(__file__).resolve().parent.parent/"dsh-imagemagick-runtime-darwin-arm64/bin/magick"
    runtime={"path":str(executable),"bytes":5860480,"sha256":"95eeb56074ef7ecc41ab24c5e8f4f9dbf28d5585649816db750b547c191b42fe"}
    info=executable.lstat()
    if not stat.S_ISREG(info.st_mode) or info.st_nlink!=1 or stat.S_IMODE(info.st_mode)!=0o755 or info.st_size!=runtime["bytes"] or executable.resolve()!=executable:
        raise ValueError("IMAGEMAGICK_RUNTIME_CHANGED")
    checked(runtime)
    # Fixed PNG decoder, bounded resources. No user options, URLs or fonts.
    result=command([str(executable),"-regard-warnings","-limit","memory","256MiB","-limit","map","0","-limit","disk","0",
        "PNG:"+str(image),"-format","%m %w %h","info:"],"edited-cover-imagemagick")
    expected="PNG "+str(binding["canvas"]["width"])+" "+str(binding["canvas"]["height"])
    if isinstance(result,bytes):result=result.decode("ascii")
    if not isinstance(result,str) or result.strip()!=expected:
        raise ValueError("COVER_IMAGE_DECODE_INVALID")
    for ref in (edited["image"],edited["project"],runtime):checked(ref)
    folder=root/("cover-"+target["platform"]+"-"+target["orientation"]);folder.mkdir()
    artifacts=[]
    for source,name,kind,role in [(image,"cover.png","cover","portrait_3_4" if target["orientation"]=="vertical" else "landscape_4_3"),
                                   (project,"cover.huizuo-cover.json","receipt","cover-project")]:
        destination=folder/name
        with destination.open("xb")as out:out.write(source.read_bytes())
        expected_sha=edited["image" if kind=="cover" else "project"]["sha256"]
        if sha(destination)!=expected_sha:raise ValueError("COVER_UPLOAD_CHANGED")
        row={"path":str(destination.relative_to(root)),"sha256":expected_sha,"bytes":destination.stat().st_size,"kind":kind,"role":role,
             "platform":target["platform"],"orientation":target["orientation"]}
        if kind=="cover":row.update(binding["canvas"])
        artifacts.append(row)
    return artifacts,{"target":target,"canvas":binding["canvas"],"boxes":[],"text":[],"editedCover":edited,
                      "imageMagick":{"runtime":runtime,"decoded":result.strip()}}
