import fs from "node:fs"; import path from "node:path";
const pats=[/sk-[A-Za-z0-9]{20,}/,/ghp_[A-Za-z0-9]{20,}/,/AKIA[A-Z0-9]{16}/,/-----BEGIN.*PRIVATE KEY-----/,/password\s*[:=]\s*["'][^"']+["']/i];
let bad=0;
(function walk(d){for(const e of fs.readdirSync(d,{withFileTypes:true})){const p=path.join(d,e.name); if(e.isDirectory())walk(p); else if(e.name==="scripts-secret-scan.mjs"){} else{const t=fs.readFileSync(p,"utf8"); for(const r of pats) if(r.test(t)){console.log("MATCH",p,r);bad++;}}}})(".");
console.log(bad?`secret scan: ${bad} matches`:"secret scan: clean"); process.exit(bad?1:0);
