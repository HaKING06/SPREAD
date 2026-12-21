import fs from 'node:fs';
import {execFileSync} from 'node:child_process';
import {steamFields} from '../src/steam-history.js';

const env = {...process.env, GIT_TERMINAL_PROMPT:'0', GCM_INTERACTIVE:'Never'};
const git = (args,input) => execFileSync('git',args,{encoding:'utf8',env,input,timeout:60000,windowsHide:true}).trim();
if (!process.argv.includes('--publish-only')) {
  if (fs.existsSync('steam-retry.txt') && Number(fs.readFileSync('steam-retry.txt','utf8')) > Date.now()) process.exit(0);
  execFileSync(process.execPath,['scripts/collect-steam.mjs'],{stdio:'inherit',timeout:480000,windowsHide:true});
}
const content=fs.readFileSync('steam.json','utf8');
const records=JSON.parse(content);
if (!Object.values(records).some(row=>steamFields(row).stHist)) throw new Error('Stale Steam data');
const blob=git(['hash-object','-w','--stdin'],content);
const tree=git(['mktree'],'100644 blob '+blob+'\tsteam.json\n');
const ref='refs/heads/steam-data';
const parent=[];
if (git(['ls-remote','origin',ref])) {
  git(['fetch','--quiet','origin',ref+':refs/remotes/origin/steam-data']);
  parent.push('-p','refs/remotes/origin/steam-data');
}
const sha=git(['commit-tree',tree,...parent,'-m','Update exact Steam sales and listings']);
git(['push','origin',sha+':'+ref]);
console.log(new Date().toISOString(),Object.keys(records).length,'Steam records published');
