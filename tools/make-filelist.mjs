// extension 폴더의 모든 파일 목록을 filelist.json 으로 만든다. 설정 화면의 "설치 파일 받기"가 이 목록으로 zip 을 만든다.
// 배포 파일을 만들기 직전(tools/build-dist.ps1)에도 자동으로 실행된다.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', 'extension');
const out = [];
(function walk(dir) {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, e.name);
    if (e.isDirectory()) walk(full);
    else out.push(path.relative(root, full).split(path.sep).join('/'));
  }
})(root);
if (!out.includes('filelist.json')) out.push('filelist.json');
out.sort();
fs.writeFileSync(path.join(root, 'filelist.json'), JSON.stringify(out, null, 1) + '\n');
console.log(`filelist.json: ${out.length}개`);
