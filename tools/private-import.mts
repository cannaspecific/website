import {readFile,readdir,writeFile} from "node:fs/promises";
import {createHash} from "node:crypto";
import {join,resolve,relative,isAbsolute} from "node:path";
import {fileURLToPath} from "node:url";
import {extractPdfText} from "../server/pdf-text";
import {parseCoaText} from "../shared/coa";

const [dir,out] = process.argv.slice(2);
if (!dir || !out) throw Error("Provide the private input folder and output JSON path");
const rel=relative(fileURLToPath(new URL("../",import.meta.url)),resolve(out));
if (!rel.startsWith("..") && !isAbsolute(rel)) throw Error("Keep outputs outside the repository");
const reports=[], seen=new Set<string>();
let duplicates=0;
for (const file of (await readdir(dir,{recursive:true})).filter(x=>/\.pdf$/i.test(x)).sort()) {
  const bytes=await readFile(join(dir,file));
  const hash=createHash("sha256").update(bytes).digest("hex");
  if(seen.has(hash)){ duplicates++; continue; }
  seen.add(hash);
  try {
    const {text,pages,truncated}=await extractPdfText(new Uint8Array(bytes));
    const parsed=text.trim()?parseCoaText(text,{sourceKind:"pdf"}):null;
    reports.push({hash,pages,truncated,parsed,state:parsed?"unverified":"needs_ocr"});
  } catch {reports.push({hash,state:"error"});}
}
await writeFile(out,JSON.stringify({duplicates,reports}),{flag:"wx"});
console.log({unique:reports.length,duplicates});
