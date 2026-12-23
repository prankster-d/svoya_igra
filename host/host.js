"use strict";
const $ = id => document.getElementById(id);
const dialog = $("card");
const feedback = document.createElement("p");
feedback.setAttribute("role","status");
$("award").before(feedback);
let state, timer, polling, busy = false, connected = false;
let events, pending = false, feedbackPlayer;
let allowCloseAt = 0, allowScoreAt = 0;
const leave=node("button","Выйти из панели");
leave.id="leave";
leave.onclick=()=>send("logout",{});
$("award").after(leave);
function node(tag,text,cls) {
    const n = document.createElement(tag);
    n.textContent = text;
    if (cls) n.className = cls;
    return n;
}
function tell(message,playerId) {
    feedbackPlayer = playerId;
    $("notice").textContent = feedback.textContent = message;
}
function canScore(id) {
    const q = state?.current;
    return connected && !busy && Date.now() >= allowScoreAt && q && !q.revealed && !q.pending &&
        q.winner?.id === id && q.queue[0]?.id === id && !q.missed?.includes(id);
}
function lock() {
    $("login").querySelector("button").disabled = busy;
    for (const b of document.querySelectorAll("#room button, #card button")) {
        b.disabled = busy || (!connected && !["logout","leave"].includes(b.id)) || b.matches(".used,.active") ||
            (b.id==="certOpen" && !certLeaders.length) ||
            (b.id==="closeCard" && (!state?.current?.revealed || Date.now()<allowCloseAt)) ||
            (b.id==="start" && !state?.stage.selected.length) ||
            (b.id==="winnerOpen" && (!$("winnerPlayer").value || !$("winnerQuestions").querySelector(":checked"))) ||
            (b.id==="finalistsOpen" && (!$("finalistsPlayers").querySelector(":checked") || !$("finalistsQuestions").querySelector(":checked"))) ||
            (b.id === "reveal" && !!state?.current?.revealed) ||
            (b.matches(".plus,.minus") && !canScore(b.parentElement.dataset.player));
        if (b.form && dialog.contains(b.form) && !b.form.querySelector("select").value) b.disabled = true;
    }
    lockCertificate();
}
function signedOut(message) {
    clearTimeout(timer);
    events?.close();
    events = null;
    pending = connected = false;
    state = null;
    certLeaders = [];
    closeCertificate();
    closeWinnerPanel();
    closeFinalistsPanel();
    $("finalistsPlayers").replaceChildren();
    dialog.close();
    $("room").hidden = true;
    $("brandingPanel").open = false;
    $("login").hidden = false;
    $("error").textContent = message;
    delete $("grid").dataset.layout;
    for (const id of ["players","award","grid","answer","label","question","buzz","buzzHistory","topics"]) $(id).replaceChildren();
    clearMedia();
    for(const id of ["condition","effect","outcome","recipient","actor","target","adjustPlayer","stakes","choice"]) $(id).replaceChildren();
    $("search").value="";
    tell("");
}
function filterTopics() {
    const clean=s=>s.toLowerCase().replaceAll("ё","е").trim();
    const term=clean($("search").value);
    let count=0;
    for (const b of $("topics").children) {
        b.hidden=!clean(b.textContent).includes(term);
        if (!b.hidden) count++;
    }
    $("found").textContent=count?"Тем: "+count:"Нет совпадений";
}
$("search").oninput=filterTopics;
function drawStage({phase,number,available,selected,counts},board,current) {
    const selecting = phase==="selecting", playing = phase==="playing", finished = phase==="finished";
    const topics = $("topics"), prepare = $("prepare");
    const exhausted = finished && !available.length;
    $("stageTitle").textContent = phase==="lobby" ? "Начало игры" :
        "Раунд "+number+(finished ? " завершён" : selecting ? " · Выбор тем" : "");
    $("stageHint").textContent = selecting ?
        (selected.length ? "Выбрано тем: "+selected.length+" · Вопросов: "+selected.reduce((sum,t)=>sum+counts[t],0) : "Выбери хотя бы одну тему.") :
        playing ? "Сыграно вопросов: "+board.filter(q=>q.used).length+" из "+board.length :
        exhausted ? "Все темы сыграны. Сбрось игру, чтобы начать заново." :
        finished ? "Счёт сохранится в следующем раунде." : "Открой первый раунд, чтобы выбрать темы.";
    prepare.hidden = !!current || exhausted || selecting || playing;
    prepare.textContent = "Раунд "+(number+1);
    $("start").hidden = topics.hidden = $("filter").hidden = !selecting;
    $("grid").hidden = !playing;
    if (!selecting) { $("search").value=""; return; }
    if (topics.childElementCount!==available.length || available.some((t,i)=>topics.children[i].textContent!==t)) {
        topics.replaceChildren(...available.map(category=>{
            const button = node("button",category);
            button.onclick = ()=>action("toggle",{category});
            return button;
        }));
    }
    for (const b of topics.children) {
        b.dataset.count=counts[b.textContent];
        b.setAttribute("aria-pressed",String(selected.includes(b.textContent)));
    }
    filterTopics();
}
function field(board,current) {
    const grid = $("grid");
    const layout = JSON.stringify(board.map(q=>[q.id,q.category,q.label]));
    if (grid.dataset.layout!==layout) {
        grid.dataset.layout = layout;
        grid.replaceChildren();
        for (const category of new Set(board.map(c=>c.category))) {
            const row = node("div","","row");
            row.append(node("div",category));
            for (const {id} of board.filter(c=>c.category===category)) {
                const button = node("button","");
                button.dataset.id = id;
                button.onclick = () => action("open",{id});
                row.append(button);
            }
            grid.append(row);
        }
    }
    const questions = new Map(board.map(q=>[String(q.id),q]));
    for (const button of grid.querySelectorAll("button")) {
        const q = questions.get(button.dataset.id);
        button.textContent = q.used?"✓":q.label;
        button.className = q.used?"used":q.id===current?.id?"active":"";
        button.setAttribute("aria-label",q.category+" · "+q.label+(q.used?" · сыграно":""));
    }
}
function roster(players,q) {
    $("players").replaceChildren();
    $("award").replaceChildren();
    if (!players.length) {
        $("players").append(node("p","Ждём игроков"));
        $("award").append(node("p","Пока никто не подключился"));
    }
    for (const p of players) {
        const row = node("div","","person");
        row.append(node("span",p.name),node("strong",p.score+" б."));
        for (const perk of p.perks||[]) {
            const clear=node("button","Снять · "+perk.name);
            clear.onclick=()=>action("clearBonus",{playerId:p.id,perkId:perk.id});
            row.append(clear);
        }
        $("players").append(row);
        if (!q || q.pool==="winner" || (q.pool==="champions" && !q.finalists.includes(p.id))) continue;
        const line = node("div","","person");
        line.dataset.player = p.id;
        const label = node("span","");
        label.append(node("bdi",p.name)," · "+p.score+" б.");
        if (q.missed?.includes(p.id)) label.append(node("small","Неверный ответ","answered"));
        if (q.correct?.id === p.id) label.append(node("small","Верный ответ","answered"));
        line.append(label);
        for (const sign of [-1,1]) {
            const b = node("button",(sign===1?"+":"−")+q.points,sign===1?"plus":"minus");
            if(sign===1)b.textContent="+"+q.reward;
            if(sign===-1&&q.noRisk) b.textContent="Неверно · 0";
            if(q.points===0) b.textContent=sign===1?"+ Верно":"− Неверно";
            b.setAttribute("aria-label",p.name+" "+b.textContent);
            b.onclick = event => {
                if (event.detail > 1 || !canScore(p.id) || q.round !== state.current.round) return;
                allowScoreAt = Date.now()+600;
                setTimeout(lock,610);
                action("score",{playerId:p.id,delta:sign*q.points,round:q.round,...(q.points===0?{correct:sign===1}:{})});
            };
            line.append(b);
        }
        $("award").append(line);
    }
}
function appendTime(element,player) {
    if (Number.isFinite(player?.elapsedMs)) {
        const seconds = (player.elapsedMs/1000).toFixed(3).replace(".",",");
        element.append(" ",node("span",seconds+" с","buzz-time"));
    }
}
function showBuzz(first,q,players) {
    const buzz = $("buzz"), list = $("buzzHistory");
    buzz.classList.toggle("winner",!!first || !!q.correct);
    if (q.pool==="winner") buzz.replaceChildren("Отвечает ",node("bdi",q.recipientName),q.revealed?" · Ответ открыт победителю":"");
    else if (q.correct) buzz.replaceChildren("Верный ответ · ",node("bdi",q.correct.name));
    else if (q.revealed) buzz.textContent = q.allMissed ? (q.kind==="secret"?"Неверный ответ":"Все ответили неверно") : "Ответ открыт игрокам";
    else if (q.preview) buzz.textContent="Игроки запоминают фото";
    else if (q.pending) buzz.textContent=q.pass?"Передай модификатор игроку":q.kind==="secret"?"Назначь игрока и ставку":"Попроси игроков записать ставки на бумаге";
    else if (q.kind==="modifier" && !q.rule.buzz) buzz.textContent="Выбери игрока для спецхода";
    else if (q.kind==="final") buzz.textContent="Игроки записывают ответы на бумаге";
    else if (first) buzz.replaceChildren("Отвечает ",node("bdi",first.name));
    else if (!players.length) buzz.textContent = "Нет игроков в сети";
    else if (players.every(p=>q.missed?.includes(p.id))) buzz.textContent = "Все игроки в сети уже ответили";
    else buzz.textContent = "Ждём нажатия «Ответить»";
    const speaker = q.correct || first;
    if (buzz.querySelector("bdi")) appendTime(buzz,speaker);
    const online = new Set(players.map(p=>p.id));
    const history = (q.buzzes || []).filter(p=>online.has(p.id));
    const last = history.at(-1);
    if (speaker && last?.id===speaker.id && last.elapsedMs===speaker.elapsedMs) history.pop();
    list.hidden = !history.length;
    list.replaceChildren(...history.map(p => {
        const item = node("li","");
        item.append(node("bdi",p.name));
        appendTime(item,p);
        return item;
    }));
}
function highlightSpeaker(speaker) {
    for (const line of $("award").querySelectorAll("[data-player]")) {
        line.classList.toggle("winner",line.dataset.player===speaker?.id);
    }
}
function clearMedia() {
    $("picture").hidden=true;
    $("picture").removeAttribute("src");
    $("extras").replaceChildren();
    $("answerImages").replaceChildren();
}
function media(q) {
    clearMedia();
    const images=[...new Set([...(q.images||[]),q.image].filter(Boolean))];
    for (const [i,url] of images.entries()) {
        const img=i?node("img",""):$("picture");
        img.src=url;
        img.alt="Иллюстрация к вопросу "+(i+1);
        img.hidden=false;
        if(i) $("extras").append(img);
    }
    for(const url of new Set(q.answerImages||[])) {
        const img=node("img","");
        img.src=url;
        img.alt="Иллюстрация к ответу";
        $("answerImages").append(img);
    }
}
function options(id,items,reset=false) {
    const field=$(id), previous=field.value;
    field.replaceChildren(...items.map(([key,name])=>new Option(name,key)));
    if(!reset && items.some(([key])=>String(key)===previous)) field.value=previous;
}
function playersFor(id,players,reset) {
    options(id,[["","Выбери игрока"],...players.map(p=>[p.id,p.name+" · "+p.score])],reset);
}
const certDialog = $("certDialog"), certLeader = $("certLeader");
let certLeaders = [], certVersion = 0, certTimer, certDraft, certReady = false, certSaving = false;
function lockCertificate() {
    $("certPdf").disabled = $("certPng").disabled = !connected || !certReady || certSaving;
    if (!connected && certDialog.open) $("certStatus").textContent = "Нет связи. Ждём обновления счёта…";
}
function closeCertificate() {
    certDialog.close();
    clearTimeout(certTimer);
    certVersion++;
    certDraft = null;
    certReady = false;
    certLeader.replaceChildren();
    $("certPrize").value = $("certNote").value = "";
    const canvas = $("certPreview").cloneNode(false);
    canvas.hidden = true;
    canvas.width = canvas.height = 0;
    $("certPreview").replaceWith(canvas);
    for (const id of ["certStatus","certDate","certScore","certHint"]) $(id).textContent = "";
    lockCertificate();
}
function drawCertificate(players) {
    const best = Math.max(...players.map(p=>p.score));
    const leaders = players.filter(p=>p.score===best).map(({id,name,score})=>({id:String(id),name,score}))
        .sort((a,b)=>a.id.localeCompare(b.id));
    const changed = JSON.stringify(leaders)!==JSON.stringify(certLeaders);
    certLeaders = leaders;
    if (!certDialog.open) return;
    if (changed) populateCertificate();
    else updateCertificate();
}
function populateCertificate() {
    const choices = certLeaders.map(p=>[p.id,p.name]);
    if (choices.length!==1) choices.unshift(["",choices.length?"Выбери победителя":"Нет игроков"]);
    options("certLeader",choices,true);
    certLeader.disabled = certLeaders.length<2;
    updateCertificate();
}
function updateCertificate() {
    const leader = certLeaders.find(p=>p.id===certLeader.value);
    const date = new Date().toLocaleDateString("ru-RU",{day:"numeric",month:"long",year:"numeric"});
    const draft = leader && {...leader,date,prize:$("certPrize").value.trim(),note:$("certNote").value.trim()};
    if (draft && JSON.stringify(draft)===JSON.stringify(certDraft)) return;
    clearTimeout(certTimer);
    const version = ++certVersion;
    certDraft = draft;
    certReady = false;
    lockCertificate();
    $("certDate").textContent = date;
    $("certScore").textContent = certLeaders.length ? certLeaders[0].score+" б." : "";
    $("certStatus").textContent = "";
    const hint = $("certHint");
    if (!draft || $("certPreview").hidden || draft.id!==$("certPreview").dataset.player) {
        $("certPreview").hidden = true;
        hint.hidden = false;
        hint.textContent = draft ? "Готовим сертификат…" :
            certLeaders.length ? "У лидеров поровну баллов. Выбери победителя." : "Нет игроков для выдачи сертификата.";
    }
    if (!draft) return;
    // A slow font or image load must never overwrite a more recent preview.
    certTimer = setTimeout(async ()=>{
        const canvas = $("certPreview").cloneNode(false);
        try {
            await window.QuizCertificate.render(canvas,draft);
            if (version!==certVersion) return;
            canvas.dataset.player = draft.id;
            canvas.hidden = false;
            $("certPreview").replaceWith(canvas);
            hint.hidden = true;
            certReady = true;
            lockCertificate();
        } catch {
            if (version!==certVersion) return;
            $("certPreview").hidden = true;
            hint.hidden = false;
            hint.textContent = "Не удалось подготовить сертификат.";
            $("certStatus").textContent = "Закрой окно и попробуй ещё раз.";
        }
    },100);
}
async function saveCertificate(format) {
    updateCertificate();
    if (!connected || !certReady || certSaving) return;
    certSaving = true;
    lockCertificate();
    const draft = certDraft;
    $("certStatus").textContent = "";
    try {
        await window.QuizCertificate.download($("certPreview"),format,draft.name);
    } catch {
        if (draft===certDraft) $("certStatus").textContent = "Не удалось скачать файл. Попробуй ещё раз.";
    } finally {
        certSaving = false;
        lockCertificate();
    }
}
$("certOpen").onclick = ()=>{
    certDialog.showModal();
    certDialog.scrollTop = 0;
    populateCertificate();
    if (certLeaders.length>1) certLeader.focus({preventScroll:true});
};
$("certClose").onclick = closeCertificate;
certDialog.oncancel = e=>{ e.preventDefault(); closeCertificate(); };
certLeader.onchange = $("certNote").oninput = $("certPrize").oninput = updateCertificate;
$("certPdf").onclick = ()=>saveCertificate("pdf");
$("certPng").onclick = ()=>saveCertificate("png");
function updateStake() {
    if(state.current.allIn) {
        const p=state.players.find(p=>p.id===$("recipient").value);
        $("stake").value=p?Math.abs(p.score):"";
    }
    lock();
}
function updateTarget(reset=false) {
    playersFor("target",state.players.filter(p=>p.id!==$("actor").value),reset);
    lock();
}
function controls(q,players,changed) {
    const secret=q.kind==="secret", modifier=q.kind==="modifier", final=q.kind==="final";
    const rule=q.rule||{}, pending=q.pending&&!q.revealed;
    if(changed) for(const id of ["delta","amount","stake"]) $(id).value="";
    $("condition").textContent=q.condition?"Условие · "+q.condition:"";
    $("effect").textContent=q.effect?"Последствие · "+q.effect:"";
    $("outcome").textContent=q.outcome||"";
    const assigned=q.winner||players.find(p=>q.missed?.includes(p.id));
    $("label").textContent=q.pool==="winner"?"Вопрос победителю":q.category+" · "+(secret&&!q.pending&&assigned?assigned.name+" · Ставка "+q.points:q.label);
    if(q.pool==="champions") $("label").textContent="Финал для победителей · "+q.id+" · "+players.filter(p=>q.finalists.includes(p.id)).map(p=>p.name).join(", ");
    $("assign").hidden=!((secret||q.pass)&&pending);
    $("begin").hidden=!(final&&pending||q.preview);
    $("begin").textContent=q.preview?"Убрать фото и показать вопрос":"Ставки записаны · Открыть вопрос";
    $("hint").hidden=!q.extraHint||q.revealed;
    $("apply").hidden=!modifier||q.pending||q.resolved||q.revealed||rule.mode==="manual"||(rule.buzz&&!q.winner);
    $("adjust").hidden=q.pool==="winner"||!(q.id==="E18"||q.id==="A21"||q.effect||modifier||final||q.bonus||players.some(p=>p.bonus));
    $("award").hidden=$("scoreTitle").hidden=$("scoreHint").hidden=!!(modifier||final||q.pending||q.pool==="winner");
    $("scoreHint").textContent=secret||q.noRisk||!q.points?"− Неверно · + Верно":"− Списать баллы и передать ход · + Начислить баллы и открыть ответ всем";
    if(!$("adjust").hidden) playersFor("adjustPlayer",players,changed);
    if(!$("assign").hidden) {
        playersFor("recipient",players,changed);
        const fixed=!!q.stakes?.length&&!q.allIn;
        $("assign").querySelector("button").textContent=q.pass?"Передать модификатор":"Передать вопрос";
        $("stake").parentElement.hidden=$("stake").disabled=fixed||q.pass;
        $("stake").readOnly=!!q.allIn;
        $("stake").min=q.allIn?"0":"1";
        $("stake").step=q.allIn?"any":"1";
        $("stakes").parentElement.hidden=!fixed;
        if(fixed) options("stakes",q.stakes.map(s=>[s,s]),changed);
        updateStake();
    }
    if(!$("apply").hidden) {
        playersFor("actor",players,changed);
        $("actor").disabled=!!(rule.buzz||q.pass);
        if(rule.buzz||q.pass) $("actor").value=q.winner?.id||"";
        $("target").required=["swap","transfer","pair"].includes(rule.mode);
        $("targetLabel").hidden=!$("target").required;
        $("targetLabel").firstChild.textContent=({C59:"Лидер",D69:"Игрок на последнем месте",H71:"Лидер или последний по условию",J79:"Лидер или последний по условию"})[q.id]||"Второй игрок";
        updateTarget(changed);
        $("amountLabel").hidden=$("amount").disabled=rule.mode!=="free";
        $("amount").required=rule.mode==="free";
        const choices=rule.mode==="roulette"?[[0,"Красное"],[1,"Чёрное"]]:
            rule.mode==="pair"?[[1000,"+1000"],[-1000,"−1000"]]:
            rule.mode==="choice"?rule.options.map(n=>[n,n]):null;
        $("choice").parentElement.hidden=!choices;
        if(choices) options("choice",choices,changed);
    }
}
$("actor").onchange=()=>updateTarget();
$("recipient").onchange=updateStake;
$("adjustPlayer").onchange=lock;
$("assign").onsubmit=e=>{
    e.preventDefault();
    action("assign",{playerId:$("recipient").value,stake:Number($($("stake").disabled?"stakes":"stake").value)});
};
$("begin").onclick=()=>action("begin");
$("hint").onclick=()=>action("hint");
$("apply").onsubmit=e=>{
    e.preventDefault();
    const args={playerId:$("actor").value};
    if($("target").required) args.targetId=$("target").value;
    if(!$("choice").parentElement.hidden) args.amount=Number($("choice").value);
    if(!$("amount").disabled) args.amount=Number($("amount").value);
    action("apply",args);
};
$("adjust").onsubmit=e=>{
    e.preventDefault();
    const delta=Number($("delta").value);
    if(!Number.isSafeInteger(delta)||!delta) return tell("Укажи ненулевое целое число.");
    action("adjust",{playerId:$("adjustPlayer").value,delta});
};
function closeWinnerPanel() {
    $("winnerToggle").setAttribute("aria-expanded","false");
    $("winnerPanel").hidden=true;
    $("winnerQuestions").replaceChildren();
    $("winnerPlayer").replaceChildren();
}
function drawWinnerPanel(previous) {
    const toggle=$("winnerToggle"), questions=state.winnerQuestions||[];
    toggle.hidden=!!state.current || !questions.length;
    if(toggle.hidden) return closeWinnerPanel();
    if($("winnerPanel").hidden) return;
    const list=$("winnerQuestions"), pick=$("winnerPlayer"), players=state.players;
    const available=questions.filter(c=>!c.used);
    if(JSON.stringify(previous?.winnerQuestions)!==JSON.stringify(questions)) {
        const selected=list.querySelector(":checked")?.value;
        list.replaceChildren(...available.map(c=>{
            const label=node("label",""), radio=node("input",""), text=node("span",c.id+" · "+c.question);
            radio.type="radio";
            radio.name="winnerQuestion";
            radio.value=c.id;
            radio.checked=c.id===selected;
            text.append(node("small","Ответ · "+c.answer));
            label.append(radio,text);
            return label;
        }));
        if(available.length && !list.querySelector(":checked")) list.querySelector("input").checked=true;
    }
    $("winnerActions").hidden=!available.length;
    const top=Math.max(...players.map(p=>p.score));
    const leaders=players.filter(p=>p.score===top);
    const scores=items=>JSON.stringify(items?.map(p=>[p.id,p.name,p.score]));
    if(scores(previous?.players)!==scores(players)) {
        playersFor("winnerPlayer",players,true);
        if(leaders.length===1) pick.value=leaders[0].id;
    }
    $("winnerHint").textContent=!available.length?"Все вопросы победителю сыграны.":
        !players.length?"Ждём подключения игрока.":leaders.length>1?"У лидеров поровну баллов. Выбери победителя.":"";
}
$("winnerToggle").onclick=()=>{
    if(!$("winnerPanel").hidden) return closeWinnerPanel();
    closeFinalistsPanel();
    $("winnerToggle").setAttribute("aria-expanded","true");
    $("winnerPanel").hidden=false;
    drawWinnerPanel();
    lock();
};
$("winnerPlayer").onchange=lock;
$("winnerPanel").onsubmit=event=>{
    event.preventDefault();
    const id=$("winnerQuestions").querySelector(":checked")?.value, playerId=$("winnerPlayer").value;
    if(id && playerId) action("winner",{id,playerId});
};
function closeFinalistsPanel() {
    $("finalistsToggle").setAttribute("aria-expanded","false");
    $("finalistsPanel").hidden=true;
    $("finalistsQuestions").replaceChildren();
    $("finalistsSearch").value="";
}
function filterFinalistsQuestions() {
    const clean=s=>s.toLowerCase().replaceAll("ё","е").trim();
    const term=clean($("finalistsSearch").value);
    const list=$("finalistsQuestions");
    let count=0;
    for(const row of list.children) {
        row.hidden=!clean(row.textContent).includes(term);
        if(row.hidden) row.querySelector("input").checked=false;
        else count++;
    }
    $("finalistsHint").textContent=!list.children.length?"Все карточки сыграны.":!count?"Нет совпадений.":
        !state.players.length?"Ждём подключения игроков.":"Выбрано игроков: "+$("finalistsPlayers").querySelectorAll(":checked").length+" · Карточек: "+count;
    lock();
}
function drawFinalistsPanel(previous) {
    const toggle=$("finalistsToggle"), cards=state.championQuestions||[], group=$("finalistsPlayers");
    toggle.hidden=!!state.current || !cards.length;
    const scores=items=>JSON.stringify(items?.map(p=>[p.id,p.name,p.score]));
    const playersChanged=scores(previous?.players)!==scores(state.players);
    if(playersChanged) {
        const selected=new Set(Array.from(group.querySelectorAll(":checked"),el=>el.value));
        group.replaceChildren(...state.players.map(p=>{
            const row=node("label",""), box=node("input","");
            box.type="checkbox";
            box.value=p.id;
            box.checked=selected.has(p.id);
            row.append(box,node("bdi",p.name+" · "+p.score+" б."));
            return row;
        }));
    }
    if(toggle.hidden && !$("finalistsPanel").hidden) return closeFinalistsPanel();
    if($("finalistsPanel").hidden) return;
    const cardsChanged=JSON.stringify(previous?.championQuestions)!==JSON.stringify(cards);
    if(cardsChanged) {
        const list=$("finalistsQuestions"), selected=list.querySelector(":checked")?.value;
        list.replaceChildren(...cards.filter(c=>!c.used).map(c=>{
            const row=node("label",""), radio=node("input",""), text=node("span","");
            radio.type="radio";
            radio.name="finalistsQuestion";
            radio.value=c.id;
            radio.checked=selected===c.id;
            const source=c.pool==="winner"?"Вопрос победителю":"Резерв";
            text.append(node("strong",[c.id,source,c.category,c.label].filter(Boolean).join(" · ")),c.question||"Спецход");
            if(c.answer && c.answer!=="—") text.append(node("small","Ответ · "+c.answer));
            row.append(radio,text);
            return row;
        }));
    }
    if(playersChanged || cardsChanged) filterFinalistsQuestions();
}
$("finalistsToggle").onclick=()=>{
    if(!$("finalistsPanel").hidden) return closeFinalistsPanel();
    closeWinnerPanel();
    $("finalistsToggle").setAttribute("aria-expanded","true");
    $("finalistsPanel").hidden=false;
    drawFinalistsPanel();
};
$("finalistsSearch").oninput=filterFinalistsQuestions;
$("finalistsSearch").onkeydown=e=>{if(e.key==="Enter") e.preventDefault();};
$("finalistsPanel").onchange=filterFinalistsQuestions;
$("finalistsPanel").onsubmit=e=>{
    e.preventDefault();
    const id=$("finalistsQuestions").querySelector(":checked")?.value;
    const playerIds=Array.from($("finalistsPlayers").querySelectorAll(":checked"),el=>el.value);
    if(id && playerIds.length) action("champions",{id,playerIds});
};
function drawExtras(data) {
    const panel=$("extraPools");
    panel.hidden=!!data.current || data.stage.phase==="selecting" || !data.extras?.length;
    if (panel.hidden) return;
    const signature=JSON.stringify(data.extras);
    if (panel.dataset.signature===signature) return;
    panel.dataset.signature=signature;
    const rows=[];
    for (const [pool,title] of [["reserve","Резерв"],["final","Финалы"]]) {
        const items=data.extras.filter(c=>c.pool===pool && !c.used);
        const row=node("div",""), pick=node("select",""), open=node("button","Открыть");
        pick.id=pool+"Pick";
        pick.setAttribute("aria-label",title);
        open.id=pool+"Open";
        open.setAttribute("aria-label",pool==="final"?"Открыть финал":"Открыть резерв");
        for (const c of items) {
            pick.add(new Option(c.id+" · "+c.category+(pool==="reserve"?" · "+c.label:""),c.id));
        }
        const last=$(pick.id)?.value;
        if(items.some(c=>c.id===last)) pick.value=last;
        open.onclick=()=>action("extra",{id:pick.value});
        row.append(node("strong",title+" · "+items.length));
        if(items.length) row.append(pick,open);
        rows.push(row);
    }
    panel.replaceChildren(...rows);
}
function draw(data) {
    drawExtras(data);
    const old = state;
    if (!connected && certDialog.open) $("certStatus").textContent = "";
    connected = true;
    $("login").hidden = true;
    $("room").hidden = false;
    const players = data.players.filter(p=>p.online !== false);
    if (data.current && certDialog.open) closeCertificate();
    drawCertificate(data.certificatePlayers ?? data.players);
    $("status").textContent = "В сети · "+players.length;
    const q = data.current, changed = old?.current?.id !== q?.id || old?.current?.round !== q?.round;
    const online = new Set(players.map(p=>p.id));
    if (feedbackPlayer && !online.has(feedbackPlayer)) tell("");
    const queue = q?.revealed ? [] : (q?.queue ?? (q?.winner ? [q.winner] : [])).filter(p=>online.has(p.id));
    const queueChanged = changed || JSON.stringify(old?.current?.queue)!==JSON.stringify(queue);
    const rosterChanged = changed || old?.current?.points!==q?.points || JSON.stringify(old?.players)!==JSON.stringify(players) ||
        JSON.stringify(old?.current?.missed)!==JSON.stringify(q?.missed) ||
        old?.current?.correct?.id !== q?.correct?.id;
    state = {...data,players,current:q && {...q,queue}};
    drawWinnerPanel(old);
    drawFinalistsPanel(old);
    const boardChanged = JSON.stringify(old?.board)!==JSON.stringify(data.board);
    if (changed || boardChanged || JSON.stringify(old?.stage)!==JSON.stringify(data.stage)) drawStage(data.stage,data.board,q);
    if (!old || changed || boardChanged) field(data.board,q);
    if (rosterChanged) roster(players,q);
    if (!q) {
        dialog.close();
        clearMedia();
    } else {
        if (rosterChanged || JSON.stringify(old?.current)!==JSON.stringify(state.current)) {
            controls(q,players,changed);
            showBuzz(queue[0],q,q.pool==="champions"?players.filter(p=>q.finalists.includes(p.id)):players);
            $("question").textContent=q.question;
            $("answer").textContent=q.answer==="—"?"Ответ не указан":q.answer;
        }
        const sources=c=>JSON.stringify([c.image,c.images,c.answerImages]);
        if(changed||sources(old.current)!==sources(q)) media(q);
        if (queueChanged || rosterChanged) highlightSpeaker(queue[0]);
        if (changed || (q.revealed && !old?.current?.revealed)) {
            allowCloseAt=Date.now()+2500;
            setTimeout(lock,2550);
        }
        if (changed) {
            $("buzzHistory").scrollTop = 0;
            if (!dialog.open) dialog.showModal();
            dialog.scrollTop = 0;
        }
        $("reveal").textContent = q.pool==="winner" ? (q.revealed?"Ответ открыт победителю":"Показать ответ победителю") : q.kind==="modifier" ? (q.revealed?"Спецход завершён":q.rule.mode==="manual"?"Завершить спецход":"Завершить без применения") : q.revealed?"Ответ открыт игрокам":"Показать ответ игрокам";
    }
    lock();
    if (!events && window.EventSource) {
        const stream = events = new EventSource("/api/host/events");
        stream.onmessage = () => {
            if (events !== stream) return;
            pending = true;
            schedule();
        };
    }
}
async function request(path,payload,signal) {
    const res = await fetch("/api/host/"+path,{
        cache:"no-store",signal,
        ...(payload && {method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify(payload)})
    });
    if (!res.ok) {
        const message = (await res.json().catch(()=>({}))).error;
        throw Object.assign(new Error(message || (res.status===429?"Слишком много запросов. Подожди немного.":"Не удалось выполнить запрос.")),{status:res.status});
    }
    return res.json();
}
function schedule(delay=1500) {
    if (!state || busy || polling) return;
    clearTimeout(timer);
    timer = setTimeout(poll,pending ? 0 : delay);
}
async function poll() {
    if (busy || polling) return;
    pending = false;
    const controller = polling = new AbortController();
    try {
        const data = await request("state",null,AbortSignal.any([controller.signal,AbortSignal.timeout(8000)]));
        if (controller.signal.aborted) return;
        if (!connected) tell("");
        draw(data);
    } catch(e) {
        if (controller.signal.aborted) return;
        if (e.status===401) return signedOut(state?"Войди снова.":"");
        connected = false;
        $("status").textContent = "Нет связи";
        tell("Восстанавливаем связь…");
        lock();
    } finally {
        if (polling === controller) {
            polling = null;
            schedule();
        }
    }
}
async function send(path,payload) {
    if (busy) return;
    busy = true;
    clearTimeout(timer);
    polling?.abort();
    polling = null;
    tell("");
    $("error").textContent = "";
    lock();
    try {
        const data = await request(path,payload,AbortSignal.timeout(8000));
        if (path==="logout") return signedOut("");
        const previous=state?.players.find(p=>p.id===payload.playerId);
        draw(data);
        if (payload.action==="adjust") $("delta").value="";
        if (payload.action==="score"||payload.action==="adjust") {
            const p=state.players.find(p=>p.id===payload.playerId);
            if (p && previous) {
                const diff=p.score-previous.score;
                tell(p.name+" · "+(diff>0?"+":"")+diff+" · Всего "+p.score,p.id);
            }
        }
    } catch(e) {
        if (e.status===401) return signedOut("Войди снова.");
        const msg=e.status===409?"Поле изменилось. Проверь текущее состояние.":e.status?e.message:"Нет подтверждения. Проверь соединение и счёт.";
        if (!state) $("error").textContent=msg;
        else {
            tell(msg);
            if (!e.status || e.status===409) connected=false;
        }
    } finally {
        busy=false;
        lock();
        schedule(connected?1500:150);
    }
}
function action(name,params={}) {
    if (state && connected) send("action",{action:name,revision:state.revision,...params});
}
$("login").onsubmit = event => {
    event.preventDefault();
    send("login",{});
};
$("logout").onclick=()=>send("logout",{});
$("prepare").onclick=()=>action("prepare",{number:state.stage.number+1});
$("start").onclick=()=>action("start");
$("reset").onclick=()=>{if(confirm("Обнулить счёт всех игроков, вернуть все темы и начать с первого раунда?")) action("reset");};
dialog.oncancel=e=>e.preventDefault();
$("closeCard").onclick=()=>action("close");
$("reveal").onclick=()=>action("show");
window.addEventListener("pageshow",e=>{if(e.persisted) location.reload();});
poll();

async function prepareLogo(file) {
    if (file.size > 10*1024*1024) throw new Error("Выбери файл до 10 МБ.");
    const bytes = new Uint8Array(await file.slice(0,8).arrayBuffer());
    const png = file.type === "image/png" && bytes.join() === "137,80,78,71,13,10,26,10";
    const jpeg = file.type === "image/jpeg" && bytes[0] === 255 && bytes[1] === 216 && bytes[2] === 255;
    if (!png && !jpeg) throw new Error("Выбери изображение PNG или JPEG.");
    const bitmap = await createImageBitmap(file).catch(() => {
        throw new Error("Не удалось прочитать изображение.");
    });
    try {
        const canvas = document.createElement("canvas");
        let scale = Math.min(1, 800 / bitmap.width, 400 / bitmap.height);
        for (;;) {
            canvas.width = Math.max(1, Math.round(bitmap.width * scale));
            canvas.height = Math.max(1, Math.round(bitmap.height * scale));
            canvas.getContext("2d").drawImage(bitmap, 0, 0, canvas.width, canvas.height);
            const logo = canvas.toDataURL("image/png");
            if (logo.startsWith("data:image/png;base64,") && logo.length <= 200000) return logo;
            if (Math.max(canvas.width,canvas.height) <= 64) throw new Error("Не удалось уменьшить логотип.");
            scale *= 0.75;
        }
    } finally {
        bitmap.close();
    }
}

const brandingFields = $("brandingFields"), brandingStatus = $("brandingStatus");
let brandingVersion = 0;
function previewLogo(logo) {
    if (logo) $("logoPreview").src = logo;
    else $("logoPreview").removeAttribute("src");
    $("logoPreview").hidden = $("removeLogo").hidden = !logo;
    $("logoFile").value = "";
}
function useBranding({name,logo}) {
    $("companyName").value = name;
    previewLogo(logo);
}
$("brandingPanel").ontoggle = async () => {
    const version = ++brandingVersion;
    if (!$("brandingPanel").open) return;
    brandingFields.disabled = true;
    brandingStatus.textContent = "Загрузка…";
    try {
        const response = await fetch("/api/branding",{cache:"no-store",signal:AbortSignal.timeout(6000)});
        if (!response.ok) throw new Error();
        const data = await response.json();
        if (version !== brandingVersion) return;
        useBranding(data);
        brandingFields.disabled = false;
        brandingStatus.textContent = "";
    } catch {
        if (version === brandingVersion) brandingStatus.textContent = "Не удалось загрузить оформление. Закрой и снова открой этот раздел.";
    }
};
$("logoFile").onchange = async event => {
    const file = event.target.files[0];
    if (!file) return;
    const version = brandingVersion;
    brandingFields.disabled = true;
    brandingStatus.textContent = "Обработка…";
    try {
        const logo = await prepareLogo(file);
        if (version !== brandingVersion) return;
        previewLogo(logo);
        brandingStatus.textContent = "Проверь логотип и нажми «Сохранить».";
    } catch (error) {
        if (version !== brandingVersion) return;
        $("logoFile").value = "";
        brandingStatus.textContent = error.message;
    } finally {
        if (version === brandingVersion) brandingFields.disabled = false;
    }
};
$("removeLogo").onclick = () => {
    previewLogo("");
    brandingStatus.textContent = "Нажми «Сохранить», чтобы удалить логотип.";
};
$("branding").onsubmit = async event => {
    event.preventDefault();
    if (brandingFields.disabled) return;
    const version = brandingVersion;
    brandingFields.disabled = true;
    brandingStatus.textContent = "Сохранение…";
    try {
        const data = await request("branding", {
            name:$("companyName").value.trim(),
            logo:$("logoPreview").getAttribute("src") || ""
        }, AbortSignal.timeout(8000));
        if (version !== brandingVersion) return;
        useBranding(data);
        brandingStatus.textContent = "Сохранено";
    } catch (error) {
        if (version !== brandingVersion) return;
        if (error.status === 401) return signedOut("Войди снова.");
        brandingStatus.textContent = error.status ? error.message : "Сохранение не подтверждено. Проверь оформление на входе.";
    } finally {
        if (version === brandingVersion) brandingFields.disabled = false;
    }
};
