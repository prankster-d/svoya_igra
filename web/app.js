"use strict";
const el = id => document.getElementById(id);
let previous = {};
let generation = 0, leaving = false;
let timer, stream, offset, bestDelay = Infinity, calibratedAt = 0;
const serverNow = () => performance.now() + offset;

function updateClock(state, sent) {
    const end = performance.now();
    if (end - calibratedAt > 30000) bestDelay = Infinity;
    if (end - sent <= bestDelay) {
        bestDelay = end - sent;
        offset = state.serverTime - (sent + end) / 2;
        calibratedAt = end;
    }
}

function listen() {
    if (stream || !window.EventSource) return;
    const source = stream = new EventSource("/api/events");
    source.onmessage = event => {
        if (!leaving && stream === source) render(JSON.parse(event.data));
    };
}

async function buzz(round) {
    if (leaving) return;
    const epoch = generation;
    const sent = performance.now();
    try {
        const response = await fetch("/api/buzz", {
            method:"POST", headers:{"Content-Type":"application/json"},
            body:JSON.stringify({round}), signal:AbortSignal.timeout(4000)
        });
        if (epoch !== generation) return;
        if (response.status === 401) return showJoin("Войди в игру снова.");
        if (!response.ok && response.status !== 409) throw new Error("Buzz failed");
        const state = await response.json();
        if (epoch !== generation) return;
        updateClock(state,sent);
        if (previous.me === state.me) render(state);
    } catch {
        if (epoch === generation) el("connection").hidden = false;
    }
}

function cell(type, text) {
    const node = document.createElement(type);
    node.textContent = text;
    return node;
}

function drawBoard(items) {
    const rows = [];
    for (const category of new Set(items.map(q => q.category))) {
        const row = document.createElement("div");
        row.className = "row";
        row.append(cell("div", category));
        const questions = items.filter(q => q.category === category);
        row.style.setProperty("--columns", questions.length);
        row.style.setProperty("--compact", Math.min(5, questions.length));
        for (const q of questions) {
            const price = q.label || q.points;
            const tile = cell("span", q.used ? "—" : price);
            if (String(price).length > 3) tile.className = "long";
            if (q.used) {
                tile.className = "used";
                tile.setAttribute("aria-label", price + " · сыграно");
            }
            row.append(tile);
        }
        rows.push(row);
    }
    el("grid").replaceChildren(...rows);
}

function drawPlayers(players, me) {
    const rows = players.map((player, index) => {
        const row = document.createElement("tr");
        const name = cell("th", "");
        name.scope = "row";
        const initials = player.name.trim().split(/\s+/u).slice(0,2).map(w=>Array.from(w)[0]).join("");
        const avatar = cell("span", initials.toUpperCase());
        avatar.className = "avatar";
        avatar.setAttribute("aria-hidden", "true");
        row.style.setProperty("--hue", (index * 47 + 219) % 360);
        const title = cell("bdi", player.name);
        name.append(avatar, title);
        if (player.id === me) {
            row.classList.add("me");
            title.id = "player";
        }
        if (player.online === false) {
            row.classList.add("offline");
            name.append(cell("small", "Вне игры"));
        } else if (player.bonus) {
            name.append(cell("small", player.bonus));
        }
        const score = cell("td", player.score);
        if (player.id === me) {
            score.id = "score";
            score.setAttribute("aria-live","polite");
        }
        row.append(name, score);
        return row;
    });
    const list = el("players");
    const top = list.closest(".roster").scrollTop;
    list.replaceChildren(...rows);
    list.closest(".roster").scrollTop = top;
}

const normalize = value => value.toLowerCase().replaceAll("ё", "е");

function filterTopics() {
    const search = normalize(el("search").value.trim());
    const selectedOnly = el("chosen").getAttribute("aria-pressed") === "true";
    let visible = 0;
    for (const topic of el("topics").children) {
        topic.hidden = (selectedOnly && !topic.classList.contains("selected")) ||
            !normalize(topic.firstChild.textContent).includes(search);
        if (!topic.hidden) visible++;
    }
    el("empty").hidden = !!visible;
    el("empty").textContent = search ? "Темы не найдены" : "Пока ничего не выбрано";
}
el("search").oninput = filterTopics;
el("chosen").onclick = event => {
    const button = event.currentTarget;
    button.setAttribute("aria-pressed", String(button.getAttribute("aria-pressed") !== "true"));
    filterTopics();
};

function drawStage(stage, current) {
    const {phase, number, available, selected} = stage;
    el("stage").hidden = !!current;
    el("grid").hidden = !!current || phase !== "playing";
    if (current) return;

    const panel = el("stage");
    panel.dataset.phase = phase;
    const topics = el("topics");
    topics.hidden = phase !== "selecting";
    el("filters").hidden = topics.hidden;
    el("empty").hidden = true;
    if (previous.stage?.number !== number || previous.stage?.phase !== phase) {
        el("search").value = "";
        el("chosen").setAttribute("aria-pressed", "false");
    }
    topics.replaceChildren();
    let title = "Раунд " + number;
    let note = "";
    if (phase === "lobby") {
        title = "Ждём ведущего";
        note = "Скоро начнётся первый раунд";
    } else if (phase === "selecting") {
        note = `Ведущий выбирает темы · Выбрано ${selected.length} из ${available.length}`;
        const chosen = new Set(selected);
        for (const name of [...selected, ...available.filter(name => !chosen.has(name))]) {
            const topic = document.createElement("li");
            topic.append(cell("span", name));
            const count = stage.counts?.[name];
            if (Number.isInteger(count)) {
                const badge = cell("small", count);
                badge.title = "Вопросов в теме";
                topic.append(badge);
            }
            if (chosen.has(name)) {
                topic.className = "selected";
                topic.setAttribute("aria-label", name + " · выбрана");
            }
            topics.append(topic);
        }
        filterTopics();
    } else if (phase === "finished") {
        title += " завершён";
        note = available.length ? "Ждём следующий раунд" : "Игра завершена";
    }
    el("stageTitle").textContent = title;
    el("stageNote").textContent = note;
    el("stageNote").hidden = !note;
}

function showText(id, value) {
    el(id).textContent = value || "";
    el(id).hidden = !value;
}

function gallery(id, urls) {
    const container = el(id);
    const sources = [...new Set(urls.filter(Boolean))];
    if (container.children.length === sources.length &&
        sources.every((url, i) => container.children[i].getAttribute("src") === url)) return;
    const question = id === "pictures";
    container.replaceChildren(...sources.map((url, i) => {
        const image = document.createElement("img");
        if (question && !i) image.id = "picture";
        image.alt = (question ? "Иллюстрация к вопросу " : "Иллюстрация к ответу ") + (i + 1);
        image.src = url;
        return image;
    }));
}

function drawQuestion(item, number, me) {
    el("card").hidden = !item;
    const open = item && !item.pending;
    const revealed = open && (item.revealed ?? item.answer != null);
    gallery("pictures", open ? item.images ?? [item.image] : []);
    gallery("answerImages", revealed ? item.answerImages ?? [] : []);
    if (!item) return;

    const {kind, points, winner} = item;
    const special = {secret:"Кот в мешке", final:"Финал", modifier:"Спецход"}[kind];
    const price = kind === "secret" && open ? "Ставка " + points + " б." : item.label || points;
    el("label").textContent = item.pool==="winner" ? "Вопрос для тебя" : [item.pool==="champions"?"Финал для победителей":item.pool==="final"?"Финал":item.pool==="reserve"?"Резерв":"Раунд " + number, item.category, item.pool==="final"?"":price].filter(Boolean).join(" · ");
    showText("special", item.pass?"Кот в мешке · Спецход":special);
    let instruction = "";
    if (item.pool==="winner" && !revealed) instruction = "Ответь вслух";
    else if (!open) instruction = item.pass?"Ведущий выбирает получателя":kind === "final" ? "Ждём ставки игроков" : "Ведущий выбирает игрока и ставку";
    else if (kind === "final" && !revealed) instruction = "Запиши ответ на бумаге";
    else if (kind === "secret" && winner) instruction = (revealed ? "Игрок · " : "Отвечает только ") + winner.name;
    else if (kind === "modifier" && winner) instruction = "Модификатор получает " + winner.name;
    if (item.pool==="champions" && !revealed && !item.finalists.includes(me))
        instruction = "Отвечают финалисты";
    showText("instruction", instruction);
    showText("bonus", item.bonus);
    showText("condition", open && item.condition);
    showText("question", open && item.question);
    showText("effect", open && item.effect);
    showText("outcome", open && item.outcome);
    showText("answer", revealed && item.answer);
    el("answerTitle").hidden = !item.answer && !el("answerImages").childElementCount;
    el("result").hidden = el("outcome").hidden && (!revealed || el("answerTitle").hidden);
}

function render(state) {
    if (leaving || (previous.me === state.me && previous.version > state.version)) return;
    const {board, players, me, current, stage} = state;
    if (JSON.stringify(previous.stage) !== JSON.stringify(stage) || !!previous.current !== !!current) {
        drawStage(stage, current);
    }
    if (JSON.stringify(previous.board) !== JSON.stringify(board)) drawBoard(board);
    if (previous.me !== me || JSON.stringify(previous.players) !== JSON.stringify(players)) drawPlayers(players, me);
    if (JSON.stringify(previous.current) !== JSON.stringify(current) || previous.stage?.number !== stage.number) {
        drawQuestion(current, stage.number, me);
    }
    el("intro").hidden = true;
    el("game").hidden = false;
    el("connection").hidden = true;
    if (!previous.me || previous.current?.id !== current?.id || previous.stage?.phase !== stage.phase) window.scrollTo(0, 0);
    previous = state;
    window.drawChase(state, serverNow, buzz);
}

function showJoin(message) {
    generation++;
    leaving = false;
    el("leave").disabled = false;
    stream?.close();
    stream = null;
    clearTimeout(timer);
    window.drawChase({current:null}, serverNow, buzz);
    previous = {};
    el("players").replaceChildren();
    el("grid").replaceChildren();
    el("topics").replaceChildren();
    drawQuestion(null);
    el("game").hidden = true;
    el("intro").hidden = false;
    refreshBranding();
    el("status").textContent = message;
    el("enter").disabled = false;
}

const errors = {
    400: "Введи другое имя.",
    409: "Это имя уже занято.",
    429: "Слишком много попыток. Попробуй чуть позже.",
    503: "В игре нет свободных мест."
};

async function sync(name) {
    if (leaving) return;
    const epoch = generation;
    clearTimeout(timer);
    el("enter").disabled = true;
    try {
        const sent = performance.now();
        const response = await fetch(name ? "/api/join" : "/api/state", {
            cache: "no-store",
            signal: AbortSignal.timeout(8000),
            ...(name && {
                method: "POST",
                headers: {"Content-Type": "application/json"},
                body: JSON.stringify({name})
            })
        });
        if (epoch !== generation) return;
        if (response.status === 401) {
            showJoin(previous.me ? "Войди в игру снова." : "");
            return;
        }
        if (!response.ok) {
            if (name && errors[response.status]) {
                const body = await response.json().catch(() => ({}));
                if (epoch !== generation) return;
                showJoin(body.error || errors[response.status]);
                return;
            }
            throw new Error("Connection error");
        }
        const state = await response.json();
        if (epoch !== generation) return;
        updateClock(state,sent);
        render(state);
        listen();
    } catch {
        if (epoch !== generation) return;
        if (el("game").hidden) el("status").textContent = "Восстанавливаем связь…";
        else el("connection").hidden = false;
    }
    timer = setTimeout(sync, 1500);
}

el("leave").onclick = async () => {
    if (leaving || !previous.me) return;
    el("name").value = el("player")?.textContent || el("name").value;
    leaving = true;
    ++generation;
    clearTimeout(timer);
    stream?.close();
    stream = null;
    el("leave").disabled = true;
    try {
        const response = await fetch("/api/leave", {
            method:"POST", headers:{"Content-Type":"application/json"},
            body:"{}", signal:AbortSignal.timeout(6000)
        });
        if (!response.ok && response.status !== 401) throw new Error("Leave failed");
        showJoin("");
        el("name").focus();
        el("name").select();
    } catch {
        leaving = false;
        el("leave").disabled = false;
        el("connection").textContent = "Не удалось подтвердить выход. Попробуй ещё раз.";
        el("connection").hidden = false;
        setTimeout(() => {
            el("connection").textContent = "Восстанавливаем связь…";
            if (previous.me && !leaving) sync();
        }, 2200);
    }
};

el("join").onsubmit = event => {
    event.preventDefault();
    const name = el("name").value.trim();
    if (name && !el("enter").disabled) {
        el("status").textContent = "Подключаемся…";
        sync(name);
    }
};
window.addEventListener("pagehide", () => {
    stream?.close();
    stream = null;
    clearTimeout(timer);
});
window.addEventListener("pageshow", e => { if (e.persisted) sync(); });
sync();

let brandingPending = false;
async function refreshBranding() {
    if (brandingPending || el("intro").hidden || document.hidden) return;
    brandingPending = true;
    try {
        const response = await fetch("/api/branding", {cache:"no-cache", signal:AbortSignal.timeout(6000)});
        if (!response.ok) return;
        const {name, logo} = await response.json();
        const image = el("companyLogo");
        el("companyName").textContent = name;
        const valid = logo?.startsWith("data:image/png;base64,");
        if (!valid) image.removeAttribute("src");
        else if (image.getAttribute("src") !== logo) image.src = logo;
        image.hidden = !valid;
        el("company").hidden = !name && !valid;
    } catch {
        // Keep the last visible design if the connection is interrupted.
    } finally {
        brandingPending = false;
    }
}
document.addEventListener("visibilitychange", refreshBranding);
setInterval(refreshBranding, 4000);
refreshBranding();

el('hostLink').addEventListener('click',async event=>{
    if(event.ctrlKey||event.metaKey||event.shiftKey||event.altKey)return;
    event.preventDefault();
    try{
        await fetch('/api/host/login',{method:'POST',headers:{'Content-Type':'application/json'},body:'{}',signal:AbortSignal.timeout(5000)});
    }finally{
        location.assign('/host/');
    }
});
