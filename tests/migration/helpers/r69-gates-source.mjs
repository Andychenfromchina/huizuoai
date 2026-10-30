import {existsSync,readFileSync} from 'node:fs';
import {fileURLToPath} from 'node:url';
import {join} from 'node:path';
export const SOURCE=fileURLToPath(new URL('../../../',import.meta.url));
export const sourceGiven=existsSync(join(SOURCE,'app'));
export const read=path=>readFileSync(join(SOURCE,path),'utf8');
export const exists=path=>existsSync(join(SOURCE,path));
