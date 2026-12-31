import { state } from './state.js';
import { auth, Outlet, BUSINESS_ID } from './firebase.js';
import { canAccessTab, switchTab, TAB_DEFS, SETUP_TABS } from './ui.js';
import { guides, setup } from './guide-catalog.js';

const $ = id => document.getElementById(id);
const rail = $('fhSettingsTabs');
if (rail) {
    const directory=document.createElement('details');
    directory.className='fh-directory';
    const summary=document.createElement('summary');
    summary.textContent='Find a setting';
    directory.append(summary);
    const groups=[
        ['Store & team',['general','branches','features','security-audit']],
        ['Billing & orders',['tax-services','delivery-fee','receipt-dev','qr-menu-offer']],
        ['Customer channels',['website','whatsapp-bot','loyalty','marketing']]
    ];
    const grid=document.createElement('div');
    directory.append(grid);
    rail.parentElement.before(directory);
    directory.ontoggle=()=>{
        if(!directory.open)return;
        grid.replaceChildren();
        for(const [title,ids] of groups){
            const group=document.createElement('section');
            group.append(node('strong',title));
            for(const id of ids){
                const tab=rail.querySelector('[data-subtab="'+id+'"]');
                if(!tab || tab.disabled || !tab.getClientRects().length)continue;
                group.append(button(tab.textContent.trim(),()=>{
                    directory.open=false;
                    tab.click();
                    tab.focus({preventScroll:true});
                }));
            }
            if(group.childElementCount>1)grid.append(group);
        }
    };
    const prev = rail.previousElementSibling, next = rail.nextElementSibling;
    const sync = () => {
        const end = rail.scrollWidth - rail.clientWidth;
        prev.disabled = rail.scrollLeft < 2;
        next.disabled = rail.scrollLeft >= end - 2;
    };
    const move = sign => rail.scrollBy({left:sign * Math.max(140,rail.clientWidth * .76),behavior:'smooth'});
    prev.onclick = () => move(-1);
    next.onclick = () => move(1);
    rail.addEventListener('scroll',sync,{passive:true});
    new ResizeObserver(sync).observe(rail);
    rail.addEventListener('wheel',e=>{
        if(e.ctrlKey || e.shiftKey || Math.abs(e.deltaX)>=Math.abs(e.deltaY)) return;
        const old=rail.scrollLeft;
        rail.scrollLeft += e.deltaY * (e.deltaMode ? 32 : 1);
        if(rail.scrollLeft!==old) e.preventDefault();
    },{passive:false});
    rail.addEventListener('click',e=>e.target.closest('button')?.scrollIntoView({block:'nearest',inline:'nearest'}));
    rail.addEventListener('keydown',e=>{
        const tabs=[...rail.querySelectorAll('button')].filter(b=>b.getClientRects().length);
        const i=tabs.indexOf(e.target);
        const dest={ArrowLeft:i-1,ArrowRight:i+1,Home:0,End:tabs.length-1}[e.key];
        if(i>=0 && dest!=null){e.preventDefault();tabs[(dest+tabs.length)%tabs.length].focus();}
    });
    sync();
}

const panel=document.createElement('aside');
panel.id='fhCoach';
panel.hidden=true;
panel.setAttribute('aria-label','Guided setup');
document.body.append(panel);
const names=Object.fromEntries(TAB_DEFS);
const current=()=>state.currentActiveTab || 'dashboard';
const allowed=g=>!!auth.currentUser && !!state.adminData && canAccessTab(g.tab) &&
    (g.key !== 'plans' || state.planAccess?.version === 2) &&
    (g.key !== 'usage' || state.planAccess?.version !== 2) &&
    (!state.locked || SETUP_TABS.includes(g.tab)) &&
    (g.tab===current() || !['loyalty','expenses'].includes(g.tab) ||
        state.features?.[g.tab==='expenses'?'expense':g.tab]===true);
let owner='', progress={}, flow=null, index=0, target=null, mode='', mini=false, lastTab='', started=0, initial=false;
const key=()=>auth.currentUser && state.adminData ? ['fhTours2',auth.currentUser.uid,BUSINESS_ID(),Outlet.current].join('/') : '';
function save(){
    try{localStorage.setItem(owner,JSON.stringify(progress));}catch{ /* private browsing */ }
}
function setupTasks(){
    return setup.map(k=>guides.find(g=>g.key===k)).filter(g=>g && allowed(g));
}
function nextTask(items){
    // Progress marks lessons reviewed, never whether an operational action succeeded.
    return items.find(g=>g.key===progress.last && Number.isInteger(progress[g.key])) ||
        items.find(g=>Number.isInteger(progress[g.key])) ||
        items.find(g=>progress[g.key]!=='done' && !(progress.bank==='done' && ['category','dish'].includes(g.key)) &&
            !(g.key==='bank' && progress.dish==='done'));
}
function pageTask(){
    if(current()==='staff-management'){
        const page=document.querySelector('.sm-subtab.active')?.dataset.smPage;
        return ({staff:'staff-cycle',roles:'access'})[page] || page || 'staff-cycle';
    }
    if(current()==='settings'){
        const tab=rail?.querySelector('.active')?.dataset.subtab;
        return ({general:'store','tax-services':'tax','whatsapp-bot':'bot',website:'web',loyalty:'loyalty-settings',
            branches:'branch',marketing:'branding','delivery-fee':'delivery','receipt-dev':'receipt','qr-menu-offer':'qr',
            features:'features','security-audit':'features'})[tab];
    }
}
const journey=guides.find(g=>g.key==='staff-cycle');
function chapter(){
    const parts=journey.chapters.map(k=>guides.find(g=>g.key===k));
    return nextTask(parts) || parts[0];
}
function migrateJourney(){
    let offset=progress['staff-cycle'];
    if(offset==null)return;
    for(const key of journey.chapters){
        const length=guides.find(g=>g.key===key).steps.length;
        if(offset==='done'||offset>=length){
            progress[key]='done';
            if(offset!=='done')offset-=length;
        }else{
            if(progress[key]!=='done')progress[key]=offset;
            if(progress.last==='staff-cycle')progress.last=key;
            break;
        }
    }
    delete progress['staff-cycle'];
    save();
}
function welcome(){
    $('fhWelcome').hidden=!owner || !!state.locked || state.planAccess?.plan!=='trial' || !!progress.dismissed || !canAccessTab('dashboard') || !panel.hidden;
    if($('fhWelcome').hidden)return;
    const task=nextTask(setupTasks());
    const label=$('fhWelcome').querySelector('strong'), hint=$('fhWelcome').querySelector('p');
    if(label)label.textContent=task?'Next in setup · '+task.title:'Setup guides reviewed';
    if(hint)hint.textContent=task?names[task.tab]+' · '+task.steps.length+' steps. You decide what to save.':'Revisit any lesson from Guide.';
    $('fhSetupOpen').textContent=task?(Number.isInteger(progress[task.key])?'Resume guide':'Start guide'):'Review guides';
}
function clear(){
    target?.classList.remove('fh-spot');
    target=null;
}
function close(){
    clear();panel.hidden=true;panel.replaceChildren();flow=null;mini=false;
    welcome();
}
function refresh(){
    const account=key();
    if(account!==owner){
        owner=account;
        try{progress=JSON.parse(localStorage.getItem(owner))||{};}catch{progress={};}
        migrateJourney();
        close();
    }
    if(lastTab!==current()){
        lastTab=current();
        if(!panel.hidden && (!flow || flow.tab!==lastTab)) close();
    }
    if(flow && !allowed(flow)) close();
    if(flow && !mini) locate();
}
function button(text,fn,style=''){
    const b=document.createElement('button');
    b.type='button';b.textContent=text;b.className=style;b.onclick=fn;return b;
}
function node(tag,value){
    const n=document.createElement(tag);n.textContent=value;return n;
}
function draw(title){
    clear();mini=false;panel.hidden=false;panel.style.cssText='';panel.className='';panel.replaceChildren();
    $('fhWelcome').hidden=true;
    const top=node('div','');top.className='fh-coach-top';
    top.append(node('strong',title));
    if(flow) top.append(button('Minimise',minimise));
    const exit=button('×',close);exit.setAttribute('aria-label','Close guide');top.append(exit);panel.append(top);
}
function menu(kind='here'){
    refresh();if(!owner)return;
    flow=null;mode=kind;draw('Restaurant guide');
    const nav=node('div','');nav.className='fh-coach-nav';
    for(const [id,t] of [['here','This page'],['setup','First setup'],['all','All guides']])
        nav.append(button(t,()=>menu(id),mode===id?'fh-selected':''));
    panel.append(nav);
    const list=node('div','');list.className='fh-coach-list';
    const items=(mode==='setup'?setupTasks():guides)
        .filter(g=>g && allowed(g) && (mode!=='here'||g.tab===current()));
    const context=mode==='here' && items.find(g=>g.key===pageTask());
    const resume=items.find(g=>g.key===progress.last && Number.isInteger(progress[g.key]));
    const preferContext=context && !['staff-cycle','store'].includes(context.key);
    const pick=mode==='all'?null:((preferContext && context) || resume || context || nextTask(items) || items[0]);
    if(pick)items.splice(0,0,...items.splice(items.indexOf(pick),1));
    const completed=items.filter(g=>progress[g.key]==='done').length;
    panel.append(node('p',mode==='setup'?completed+' of '+items.length+' lessons reviewed. Skip anything your outlet does not use.':
        mode==='here'?names[current()]+' · Learn on this page. You control every change.':'Choose a task. Finish or save any open form before switching pages.'));
    if(mode==='all'){
        const search=document.createElement('input');search.placeholder='Find a task or page';search.type='search';
        search.oninput=()=>{for(const b of list.children)b.hidden=!b.textContent.toLowerCase().includes(search.value.trim().toLowerCase());};
        panel.append(search);
    }
    for(const g of items){
        const step=progress[g.key];
        const b=button('',()=>start(g,Number.isInteger(step)?step:0),'fh-lesson');
        b.append(node('strong',(step==='done'?'✓ ':'')+g.title),node('small',names[g.tab]+' · '+(Number.isInteger(step)?'Resume at '+(step+1)+' of ':'')+g.steps.length+' steps'));
        if(g.chapters){
            const done=g.chapters.filter(k=>progress[k]==='done').length;
            b.lastChild.textContent=done+' of 5 milestones reviewed · '+(done===5?'Review again':chapter().title);
        }
        if(g===pick){
            b.classList.add('fh-pick');
            b.prepend(node('span',Number.isInteger(step)?'Continue':step==='done'?'Review':mode==='setup'?'Next in setup':'Start here'));
        }
        list.append(b);
    }
    panel.append(list);
    if(pick && items.length>1){
        const toggle=button('Other tasks ('+(items.length-1)+')',()=>{
            const expand=toggle.getAttribute('aria-expanded')!=='true';
            toggle.setAttribute('aria-expanded',String(expand));
            toggle.textContent=expand?'Show fewer tasks':'Other tasks ('+(items.length-1)+')';
            for(const b of Array.from(list.children).slice(1))b.hidden=!expand;
            if(expand)list.children[1]?.focus();
        },'fh-other');
        toggle.setAttribute('aria-expanded','false');
        for(const b of Array.from(list.children).slice(1))b.hidden=true;
        panel.append(toggle);
    }
    if(mode==='here' && !['chat','customer-app','tables','combos','loyalty'].includes(current()))
        panel.append(button('Read page notes',()=>{close();document.querySelector('[data-action=openPageGuide]')?.click();}));
    panel.querySelector('.fh-lesson')?.focus({preventScroll:true});
}
async function start(g,i){
    if(!allowed(g))return close();
    if(g.chapters){
        const next=chapter();
        mode='here';
        return start(next,Number.isInteger(progress[next.key])?progress[next.key]:0);
    }
    const account=owner, previous=mode;
    if(current()!==g.tab){
        close();
        await switchTab(g.tab);
        refresh();
        if(current()!==g.tab||account!==owner||!allowed(g))return;
    }
    mode=previous;flow=g;index=Math.min(i,g.steps.length-1);render();
}
function forward(){
    if(!flow)return;
    if(index+1<flow.steps.length){index++;render();return;}
    progress[flow.key]='done';progress.last=flow.key;save();
    if(journey.chapters.includes(flow.key) && mode==='here'){
        const next=chapter();
        menu('here');
        if(progress[next.key]!=='done'){
            const list=panel.querySelector('.fh-coach-list');
            const link=button('Next milestone · '+next.title,()=>start(next,Number.isInteger(progress[next.key])?progress[next.key]:0),'fh-primary');
            list.before(link);
            link.focus({preventScroll:true});
        }
        return;
    }
    menu(mode);
}
function minimise(){
    clear();mini=true;panel.className='fh-mini';panel.style.cssText='';
    panel.replaceChildren(button('Resume guide · '+(index+1)+' / '+flow.steps.length,render,'fh-primary'));
}
function render(){
    if(!flow||!allowed(flow))return close();
    const step=flow.steps[index];
    progress[flow.key]=index;progress.last=flow.key;save();
    draw((index+1)+' / '+flow.steps.length+' · '+names[flow.tab]);
    const meter=document.createElement('progress');meter.max=flow.steps.length;meter.value=index+1;
    const heading=node('h3',step.label);heading.setAttribute('aria-live','polite');
    const hint=node('small','');hint.id='fhDirection';hint.setAttribute('role','status');
    const actions=node('div','');actions.className='fh-coach-actions';
    const back=button('Back',()=>{if(index>0){index--;render();}});back.disabled=index===0;
    actions.append(button('Guides',()=>menu(mode)),back,button(index===flow.steps.length-1?'Finish':step.click?'Skip':'Next',forward,step.click && index<flow.steps.length-1?'fh-skip':'fh-primary'));
    const recover=button('Find previous control',()=>{
        for(let n=index-1;n>=0;n--){
            const item=flow.steps[n];
            if(item.click && [...document.querySelectorAll(item.selector)].some(visible)){
                index=n;render();return;
            }
        }
        index=0;render();
    });
    recover.id='fhRecover';recover.hidden=true;
    if(journey.chapters.includes(flow.key)){
        const completed=journey.chapters.filter(k=>progress[k]==='done').length;
        panel.append(node('small',flow.title+' · '+completed+'/5 reviewed'));
    }
    panel.append(meter,heading,node('p',step.detail),hint,recover,actions);
    if(index>0)panel.append(button('Restart',()=>{index=0;render();},'fh-restart'));
    started=Date.now();initial=true;locate();
}
function visible(el){
    if(!el||!el.getClientRects().length||getComputedStyle(el).visibility==='hidden')return false;
    return !el.closest('[hidden], [aria-hidden=true]');
}
function locate(){
    const step=flow.steps[index];
    const el=[...document.querySelectorAll(step.selector)].find(visible);
    const hint=$('fhDirection');
    const announce=message=>{if(hint.textContent!==message)hint.textContent=message;};
    if(!el){
        clear();initial=true;
        const gate=flow.tab==='staff-management' && visible($('smGate'));
        $('fhRecover').hidden=gate||!index||Date.now()-started<1100;
        if(gate){
            const enable=$('smGate').querySelector('button');
            if(enable && visible(enable)){
                target=enable;enable.classList.add('fh-spot');position();
                announce('First enable Staff Management for this outlet. This changes the outlet setting. Continue only if authorised.');
                return;
            }
        }
        announce(gate?'Complete the staff access check or ask an administrator to enable it.':
          Date.now()-started<1100?'Looking for this control…':'Control unavailable. Open the required form or page, check your access, or skip this step.');
        return;
    }
    $('fhRecover').hidden=true;
    if(el!==target){
        clear();target=el;el.classList.add('fh-spot');
        if(initial){initial=false;el.scrollIntoView({block:'center',inline:'nearest'});}
    }
    announce(el.matches(':disabled')?'This control is disabled. Complete its prerequisites first.':
        step.click?'Click the highlighted control to continue.':'Review the highlight, then continue when ready.');
    position();
}
function position(){
    if(!target||mini||!flow)return;
    const r=target.getBoundingClientRect(), box=panel.getBoundingClientRect();
    const view=window.visualViewport, w=view?.width||innerWidth,h=view?.height||innerHeight;
    const top=view?.offsetTop||0, gap=12;
    const right=w-box.width-gap;
    let x=right,y=top+h-box.height-gap;
    if(r.right+gap<right)x=right;
    else if(r.left>box.width+gap*2)x=gap;
    else {
        const above=r.top-top-2*gap, below=top+h-r.bottom-2*gap;
        const room=Math.max(above,below);
        panel.style.maxHeight=room>=140 ? Math.floor(room)+'px' : '';
        y=above>below ? top+gap : Math.max(top+gap,top+h-panel.offsetHeight-gap);
    }
    panel.style.left=Math.max(6,x)+'px';panel.style.top=Math.max(top+6,y)+'px';
    panel.style.bottom=panel.style.right='auto';
}
document.addEventListener('click',e=>{
    if(!flow || mini || !target || !flow.steps[index].click || e.target.closest('#fhCoach'))return;
    const match=e.target.closest(flow.steps[index].selector);
    if(!match||match.matches(':disabled'))return;
    const old=flow,n=index;
    requestAnimationFrame(()=>{if(flow===old && index===n && !mini)forward();});
},true);
document.addEventListener('keydown',e=>{if(e.key==='Escape'&&!panel.hidden)close();});
document.addEventListener('scroll',position,true);
window.addEventListener('resize',position);
window.visualViewport?.addEventListener('resize',position);
$('fhGuideOpen').onclick=()=>panel.hidden?menu():close();
$('fhGuideMobile').onclick=$('fhGuideOpen').onclick;
$('fhSetupOpen').onclick=()=>{
    refresh();
    const task=nextTask(setupTasks());
    if(!task)return menu('setup');
    mode='setup';
    start(task,Number.isInteger(progress[task.key])?progress[task.key]:0);
};
$('fhWelcomeHide').onclick=()=>{progress.dismissed=true;save();welcome();};
document.addEventListener('tenantResolved',refresh);
window.addEventListener('fh-staff-exit',close);
new MutationObserver(refresh).observe($('currentTabTitle'),{childList:true,subtree:true,characterData:true});
setInterval(()=>{if(!document.hidden && (!panel.hidden||!owner||!auth.currentUser||owner!==key()))refresh();},400);
refresh();
