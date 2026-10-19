import {need,fail} from './strict-json.mjs';
// Deliberately narrow static parser: little-endian thin 64-bit Mach-O only.
// No otool, file, codesign, dyld, imports or executable probes are invoked.
export function inspectMachO(b) {
  need(b.length>=32,'MACHO_HEADER_INVALID');
  need(b.readUInt32LE(0)===0xfeedfacf,'MACHO_FORMAT_UNSUPPORTED');
  const cpu=b.readUInt32LE(4),arch=cpu===0x100000c?'arm64':cpu===0x1000007?'x64':'unsupported';
  need(arch!=='unsupported','MACHO_ARCH_UNSUPPORTED');
  const filetype=b.readUInt32LE(12),n=b.readUInt32LE(16),size=b.readUInt32LE(20);
  need(n<=4096&&size<=4*1024*1024&&32+size<=b.length,'MACHO_COMMANDS_INVALID');
  const loads=[],rpaths=[]; let at=32,platform=null,minimumMacOS=null;
  const minimum=(value)=>{const v=[value>>>16,(value>>>8)&255,value&255].join('.');need(minimumMacOS===null||minimumMacOS===v,'MACHO_MINIMUM_OS_CONFLICT');minimumMacOS=v;};
  const text=(start,end)=>{need(start<end,'MACHO_STRING_INVALID');const zero=b.indexOf(0,start);need(zero>=start&&zero<end,'MACHO_STRING_INVALID');try{return new TextDecoder('utf-8',{fatal:true}).decode(b.subarray(start,zero));}catch{fail('MACHO_STRING_INVALID');}};
  for(let i=0;i<n;i++) {
    need(at+8<=32+size,'MACHO_COMMANDS_INVALID'); const cmd=b.readUInt32LE(at),len=b.readUInt32LE(at+4);
    need(len>=8&&len%8===0&&at+len<=32+size,'MACHO_COMMANDS_INVALID');
    if([0xc,0x80000018,0x8000001f,0x80000023,0x20,0xd].includes(cmd)) {
      need(len>=24,'MACHO_COMMANDS_INVALID');const off=b.readUInt32LE(at+8);need(off>=24&&off<len,'MACHO_STRING_INVALID');
      if(cmd!==0xd)loads.push(text(at+off,at+len));
    } else if(cmd===0x8000001c) {
      need(len>=16,'MACHO_COMMANDS_INVALID');const off=b.readUInt32LE(at+8);need(off>=12&&off<len,'MACHO_STRING_INVALID');rpaths.push(text(at+off,at+len));
    } else if(cmd===0x32) { need(len>=24,'MACHO_COMMANDS_INVALID');const p=b.readUInt32LE(at+8);need(platform===null||platform===p,'MACHO_PLATFORM_CONFLICT');platform=p;minimum(b.readUInt32LE(at+12)); }
    else if(cmd===0x24) { need(len>=16,'MACHO_COMMANDS_INVALID');need(platform===null||platform===1,'MACHO_PLATFORM_CONFLICT');platform=1;minimum(b.readUInt32LE(at+8)); }
    at+=len;
  }
  need(at===32+size,'MACHO_COMMANDS_INVALID');
  need(platform===null||platform===1,'MACHO_PLATFORM_MISMATCH');
  return {arch,filetype,loads,rpaths,platform:platform===1?'darwin':'UNVERIFIED',minimumMacOS};
}
