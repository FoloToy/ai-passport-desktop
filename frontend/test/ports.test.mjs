import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
const source = fs.readFileSync(new URL('../app.js', import.meta.url), 'utf8');
function extract(name) {
 const start = source.indexOf(`function ${name}(`);
 const end = source.indexOf('\nfunction ', start + 10);
 return source.slice(start, end);
}
function setup(ports, selected = 'COM3') {
 const S = {modal:'flash', server:{native:true,flash:{stage:'idle'}},bySlug:new Map([['fixture',{title:'fixture',ready:true}]]),flash:{mode:'play',slug:'fixture',port:selected,agree:true,ports,scanning:false}};
 const ctx=vm.createContext({S,t:s=>s,esc:String,pick:s=>s,api:async()=>ports,updateModal(){}});
 vm.runInContext(extract('flashBody'),ctx);
 // The declaration starts with async, which is outside the extraction prefix.
 vm.runInContext('async '+source.slice(source.indexOf('function scanPorts('),source.indexOf('\nfunction startPortScan')),ctx);
 return {S,html:()=>vm.runInContext('flashBody()',ctx),scan:()=>vm.runInContext('scanPorts()',ctx)};
}
const port=(path,conflict=false)=>({path,conflict,vid:0x303a,pid:0x1001,label:path,recommended:!conflict});
test('ambiguous selected port is disabled and cannot enable installation',async()=>{
 const ui=setup([port('COM3',true)]);
 const html=ui.html();assert.match(html,/disabled data-action="pick-port"/);assert.doesNotMatch(html,/'checked'| checked /);
 assert.match(html,/data-action="start-flash" disabled/);assert.match(html,/role="alert"/);
 await ui.scan();assert.equal(ui.S.flash.port,'');
});
test('refresh selects usable device, never an ambiguous row',async()=>{
 const ui=setup([port('COM3',true),port('COM4')]);await ui.scan();assert.equal(ui.S.flash.port,'COM4');
 assert.equal((ui.html().match(/ checked /g)||[]).length,1);
 assert.match(ui.html(),/data-action="start-flash" >/);
});
test('refresh clears disappeared port; distinct selection is retained',async()=>{
 const gone=setup([]);await gone.scan();assert.equal(gone.S.flash.port,'');
 const ui=setup([port('COM3'),port('COM4')],'COM4');await ui.scan();assert.equal(ui.S.flash.port,'COM4');
});
test('both languages explain conflicts',()=>{
 assert.equal((source.match(/err_port_conflict:/g)||[]).length,2);
 assert.equal((source.match(/port_conflict_help:/g)||[]).length,2);
});
