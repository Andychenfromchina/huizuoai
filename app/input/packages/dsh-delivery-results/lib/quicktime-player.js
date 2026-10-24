// Executed only by the trusted native bridge. argv is data, never source code.
// QuickTimePlayerX.sdef: play(document), playing, current time, duration.
function run(argv) {
  try {
    var mode=argv[0],path=argv[1],app=Application('com.apple.QuickTimePlayerX');
    if((mode!=='open'&&mode!=='status')||typeof path!=='string'||path.charAt(0)!=='/')throw Error('INVALID_TARGET');
    // Array entries are name-bound in JXA; equal basenames can alias different files.
    function matching(){var matches=[],count=app.documents().length;for(var i=0;i<count;i++){var d=app.documents.at(i);try{if(String(d.file())===path)matches.push(d)}catch(_){}}return matches;}
    var created=false;
    // A status check must not launch QuickTime and restore unrelated documents.
    if(!app.running()){
      if(mode==='status')return JSON.stringify({state:'NOT_OPEN'});
      app.open(Path(path));created=true;
    }
    var matches=matching();
    if(matches.length>1)return JSON.stringify({state:'UNKNOWN'});
    if(!matches.length){
      if(mode==='status')return JSON.stringify({state:'NOT_OPEN'});
      if(created)return JSON.stringify({state:'UNKNOWN'});
      app.open(Path(path));created=true;matches=matching();
    }
    if(matches.length!==1)return JSON.stringify({state:'UNKNOWN'});
    var doc=matches[0];
    if(mode==='open'){
      var duration=doc.duration(),current=doc.currentTime();
      if(created||Number.isFinite(duration)&&duration>0&&current>=duration)doc.currentTime=0;
      if(!doc.playing())app.play(doc);
      var windows=app.windows().filter(function(w){try{return String(w.document().file())===path}catch(_){return false}});
      if(windows.length===1)windows[0].index=1;
      app.activate();
      // orderedDocuments may move when a window is raised. Resolve the path again.
      matches=matching();if(matches.length!==1)return JSON.stringify({state:'UNKNOWN'});
      doc=matches[0];
    }
    if(String(doc.file())!==path)return JSON.stringify({state:'UNKNOWN'});
    var result={state:doc.playing()?'PLAYING':'OPENED_NOT_PLAYING',currentTime:doc.currentTime(),duration:doc.duration()};
    if(String(doc.file())!==path)return JSON.stringify({state:'UNKNOWN'});
    return JSON.stringify(result);
  } catch(error) {
    var number=Number(error.errorNumber===undefined?error.number:error.errorNumber);
    return JSON.stringify({state:number===-1743?'AUTOMATION_DENIED':number===-10814?'UNAVAILABLE':number===-1708?'UNSUPPORTED':'UNKNOWN'});
  }
}
