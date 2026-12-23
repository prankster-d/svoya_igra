"use strict";
window.QuizCertificate = (() => {
    const background = new Image();
    const font = '"Arial Black", "Segoe UI", Arial, sans-serif';
    const plural = new Intl.PluralRules("ru");
    const labels = {one:"очко", few:"очка", many:"очков", other:"очка"};
    function scoreText(score) {
        return score.toLocaleString("ru-RU") + " " + labels[plural.select(score)];
    }

    function lines(ctx, text, width) {
        const result = [];
        let line = "";
        for (const word of text.trim().split(/\s+/u)) {
            const next = line ? line+" "+word : word;
            if (ctx.measureText(next).width <= width) {
                line = next;
                continue;
            }
            if (line) result.push(line);
            line = "";
            for (const ch of word) {
                if (ctx.measureText(line+ch).width > width) {
                    result.push(line);
                    line = "";
                }
                line += ch;
            }
        }
        if (line) result.push(line);
        return result;
    }

    function paintText(ctx, text, y, size, width, color, shadow, depth, maxLines=1, regular=false) {
        let rows;
        for (; size>10; --size) {
            ctx.font = regular ? size+"px Arial, sans-serif" : "900 "+size+"px "+font;
            rows = lines(ctx, text, width);
            if (rows.length<=maxLines && (rows.length===1 || size*rows.length*1.14<=80)) break;
        }
        rows.forEach((line, i) => {
            const baseline = y + (i-(rows.length-1)/2)*size*1.14;
            if (depth) {
                ctx.fillStyle = shadow;
                ctx.fillText(line,720,baseline+depth,width);
            }
            if (depth>10) {
                ctx.fillStyle = "#9688ee";
                ctx.fillText(line,720,baseline+depth/2,width);
            }
            ctx.fillStyle = color;
            ctx.fillText(line,720,baseline,width);
        });
    }

    function trophy(ctx,x,y) {
        ctx.save();
        ctx.translate(x,y);
        const gold=ctx.createLinearGradient(0,0,0,60);
        gold.addColorStop(0,"#fffed1");
        gold.addColorStop(.6,"#ffe443");
        gold.addColorStop(1,"#ff9e16");
        ctx.strokeStyle="#ffda31";
        ctx.lineWidth=5;
        ctx.stroke(new Path2D("M16 11H4Q4 31 23 32M50 11H62Q62 31 43 32M15 61H51"));
        ctx.fillStyle=gold;
        ctx.fill(new Path2D("M13 5H53Q52 36 37 41V49L47 54V59H19V54L29 49V41Q14 36 13 5"));
        ctx.fillStyle="#ea8016";
        ctx.fill(new Path2D("M33 10L36 17L44 18L38 24L40 32L33 28L26 32L28 24L22 18L30 17Z"));
        ctx.restore();
    }

    function ribbon(ctx) {
        ctx.save();
        ctx.translate(240,570);
        ctx.fillStyle="#ae0952";
        ctx.fill(new Path2D("M0 26H127V116H0L28 71ZM960 26H833V116H960L932 71Z"));
        ctx.fillStyle="#810c4c";
        ctx.fill(new Path2D("M67 97L127 116V86ZM893 97L833 116V86Z"));
        const pink=ctx.createLinearGradient(0,3,0,95);
        pink.addColorStop(0,"#ff4387");
        pink.addColorStop(1,"#d90058");
        ctx.beginPath();
        ctx.roundRect(66,7,828,94,18);
        ctx.fillStyle="#750f5e";
        ctx.fill();
        ctx.beginPath();
        ctx.roundRect(66,3,828,92,18);
        ctx.fillStyle=pink;
        ctx.fill();
        ctx.strokeStyle="#ff9fc1";
        ctx.lineWidth=3;
        ctx.stroke();
        ctx.restore();
    }

    async function render(canvas,{name,score,date,prize="",note=""}) {
        if (!background.src || (background.complete && !background.naturalWidth))
            background.src="/host/certificate.svg";
        await background.decode();
        canvas.width=2880;
        canvas.height=2036;
        const ctx=canvas.getContext("2d",{alpha:false});
        ctx.scale(2,2);
        ctx.drawImage(background,0,0,1440,1018);
        ctx.textAlign="center";
        ctx.textBaseline="middle";
        ctx.letterSpacing="4px";
        paintText(ctx,"СЕРТИФИКАТ ПОБЕДИТЕЛЯ",263,34,1130,"#fff397","#231356",3);
        ctx.letterSpacing="0px";
        paintText(ctx,name,357,150,1070,"white","#26156e",13);

        const text=scoreText(score);
        const scoreY=prize.trim()?500:537;
        ctx.font="900 54px "+font;
        const half=Math.min(400,ctx.measureText(text).width/2);
        trophy(ctx,720-half-74,scoreY-34);
        ctx.save();
        ctx.translate(40,0);
        paintText(ctx,text,scoreY,54,800,"#ffe94a","#4e267d",4);
        ctx.restore();
        for (const side of [-1,1]) {
            const x=720+side*(half+61);
            const gold=ctx.createLinearGradient(x,0,x+side*102,0);
            gold.addColorStop(0,"#ffdf66");
            gold.addColorStop(1,"transparent");
            ctx.fillStyle=gold;
            ctx.fillRect(x,scoreY,side*102,2);
        }
        note=note.trim().replace(/^\*+\s*/,"");
        prize=prize.trim().replace(/\s*\*+$/,"");
        if (prize) {
            ribbon(ctx);
            paintText(ctx,prize+(note?"*":""),619,48,772,"white","#aa0c51",3,2);
        }
        paintText(ctx,date+(!prize&&note?"*":""),prize?722:670,27,820,"white","#231356",3);
        if (note) paintText(ctx,"* "+note,939,19,1240,"#ded9ff",null,0,3,true);
    }

    function encode(canvas,type) {
        return new Promise((resolve,reject)=>canvas.toBlob(blob=>{
            if (blob) resolve(blob);
            else reject(new Error("Не удалось создать изображение"));
        },type,0.97));
    }

    // One landscape A4 page. Use byte offsets for the PDF cross-reference table.
    async function pdf(canvas) {
        const image=await encode(canvas,"image/jpeg");
        const parts=[], offsets=[];
        let length=0;
        function append(value) {
            const bytes=typeof value==="string"?new TextEncoder().encode(value):value;
            parts.push(bytes);
            length+=bytes.size ?? bytes.byteLength;
        }
        function object(body,stream) {
            offsets.push(length);
            append(offsets.length+" 0 obj\n"+body+"\n");
            if (stream) {
                append("stream\n");
                append(stream);
                append("\nendstream\n");
            }
            append("endobj\n");
        }
        append("%PDF-1.4\n");
        object("<< /Type /Catalog /Pages 2 0 R >>");
        object("<< /Type /Pages /Kids [3 0 R] /Count 1 >>");
        object("<< /Type /Page /Parent 2 0 R /MediaBox [0 0 841.89 595.28] /Resources << /XObject << /Art 4 0 R >> >> /Contents 5 0 R >>");
        object("<< /Type /XObject /Subtype /Image /Width "+canvas.width+" /Height "+canvas.height+
            " /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode /Length "+image.size+" >>",image);
        const paint="q 841.89 0 0 595.28 0 0 cm /Art Do Q";
        object("<< /Length "+paint.length+" >>",paint);
        const start=length;
        append("xref\n0 6\n0000000000 65535 f \n");
        for (const offset of offsets) append(String(offset).padStart(10,"0")+" 00000 n \n");
        append("trailer\n<< /Size 6 /Root 1 0 R >>\nstartxref\n"+start+"\n%%EOF\n");
        return new Blob(parts,{type:"application/pdf"});
    }
    async function download(canvas,format,name) {
        const blob=format==="pdf"?await pdf(canvas):await encode(canvas,"image/png");
        const link=document.createElement("a");
        link.href=URL.createObjectURL(blob);
        link.download="Сертификат — "+name.replace(/[^\p{L}\p{N} _-]/gu,"_")+"."+format;
        document.body.append(link);
        link.click();
        link.remove();
        setTimeout(()=>URL.revokeObjectURL(link.href),60000);
    }
    return {render,download};
})();
