"use strict";
(() => {
    const game = document.getElementById("game");
    const arena = document.getElementById("arena");
    const button = document.getElementById("buzz");
    const winner = document.getElementById("winner");
    const card = document.getElementById("card");
    let current, clock, submitRound, pending, frame;
    let width, height;

    function measure() {
        width = arena.clientWidth - button.offsetWidth - 8;
        height = arena.clientHeight - button.offsetHeight - 8;
    }
    new ResizeObserver(measure).observe(arena);

    // One unit per side, independent of screen proportions and dropped frames.
    function position({seed, startedAt}, now) {
        const seconds = Math.max(0, now - startedAt) / 1000;
        const speed = .26 + ((seed >>> 1) & 255) / 1600;
        const frequency = 1 + ((seed >>> 9) & 255) / 160;
        const distance = speed * seconds + .115 * Math.sin(seconds * frequency);
        const phase = (seed >>> 17) / 8192 + (seed & 1 ? distance : -distance);
        return (phase % 4 + 4) % 4;
    }

    function move() {
        const p = position(current, clock());
        const x = Math.min(1, p, 3 - p < 0 ? 0 : 3 - p);
        const y = Math.min(1, Math.max(0, p - 1), 4 - p);
        button.style.transform = `translate3d(${x * width}px,${y * height}px,0)`;
        frame = requestAnimationFrame(move);
    }

    button.onpointerdown = async event => {
        event.preventDefault();
        if (!event.isTrusted || !event.isPrimary || event.button !== 0 ||
            button.hidden || button.disabled || !current) return;
        const round = current.round;
        pending = round;
        button.disabled = true;
        try {
            await submitRound(round);
        } finally {
            if (pending === round) {
                pending = null;
                button.disabled = button.hidden;
            }
        }
    };

    window.drawChase = (state, now, submit) => {
        const previous = current;
        current = state.current;
        clock = now;
        submitRound = submit;
        game.classList.toggle("live", !!current);
        const first = current?.winner;
        const answered = new Set(current?.missed ?? current?.answeredIds);
        const excluded = answered.has(state.me);
        const allAnswered = excluded && state.players.every(player => player.online === false || answered.has(player.id));
        const revealed = current?.revealed ?? current?.answer != null;
        const correct = current?.correct;
        let message = "";
        const cardShowsStatus = current?.pending || current?.outcome ||
            (!revealed && (current?.kind === "secret" || current?.kind === "modifier" && first));
        if (!cardShowsStatus && revealed) {
            if (correct) message = (correct.id === state.me ? "Верно!" : correct.name) + " +" + current.reward + " б.";
            else if (current.allMissed) message = current.kind==="secret" ? "Неверный ответ" : "Все ответили неверно";
        } else if (!cardShowsStatus) {
            message = [
                excluded && (current.noRisk ? "Неверно · без штрафа" : "Неверно −" + current.points + " б."),
                allAnswered && "Все ответили",
                first && (first.id === state.me ? "Твой ход! Отвечай" : "Отвечает " + first.name)
            ].filter(Boolean).join(" · ");
        }
        if (winner.textContent !== message) winner.textContent = message;
        winner.hidden = !message;
        button.hidden = current?.canBuzz !== true || current.pending || excluded || !!first || revealed ||
            current.kind === "secret" || current.kind === "final";
        arena.classList.toggle("stationary", button.hidden);
        arena.classList.toggle("revealed", revealed);
        arena.classList.toggle("chasing", !button.hidden && !winner.hidden);
        button.disabled = button.hidden || pending === current?.round;

        if (current && (current.round !== previous?.round || current.pending !== previous?.pending ||
            current.outcome !== previous?.outcome || (revealed && !(previous?.revealed ?? previous?.answer != null)))) {
            card.scrollTop = 0;
            window.scrollTo(0, 0);
        }
        if (button.hidden) {
            cancelAnimationFrame(frame);
            frame = null;
        } else if (!frame) {
            measure();
            move();
        }
    };
})();
