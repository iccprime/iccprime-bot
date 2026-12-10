import { COMMENTARY, esc, randId, tg, addStats } from "./data.js";

function hcKeyboard(matchId) {
  return {
    inline_keyboard: [
      [1, 2, 3].map((n) => ({ text: `${n}️⃣`, callback_data: `hc_play:${matchId}:${n}` })),
      [4, 5, 6].map((n) => ({ text: `${n}️⃣`, callback_data: `hc_play:${matchId}:${n}` })),
      [{ text: "🏳️ Forfeit Match", callback_data: `hc_forfeit:${matchId}` }]
    ]
  };
}

function progressBar(current, target) {
  const totalBlocks = 8;
  const filled = Math.min(totalBlocks, Math.round((current / Math.max(1, target)) * totalBlocks));
  return "🟩".repeat(filled) + "⬜".repeat(totalBlocks - filled);
}

function hcBoardText(g) {
  const isSO = g.max_balls > 0;
  const header = isSO ? `⚡ <b>ICC PRIME • SUPER OVER</b>` : `🏏 <b>ICC PRIME • LIVE MATCH</b>`;
  const innLabel = g.innings === 1 ? "1ST INNINGS" : "2ND INNINGS (CHASE)";
  const score = g.innings === 1 ? g.score1 : g.score2;
  const ballsStr = isSO ? `${g.balls}/${g.max_balls} balls` : `${g.balls} balls`;

  const recentBalls = (g.ball_log || "").split(",").filter(Boolean).slice(-6);
  const strip = recentBalls.length ? recentBalls.map((b) => `[ ${b} ]`).join(" ") : "[ Waiting for 1st ball ]";

  const chaseBlock = g.innings === 2
    ? `\n🎯 <b>Target: ${g.target}</b> • Need <b>${Math.max(0, g.target - g.score2)}</b>${isSO ? ` in ${g.max_balls - g.balls}b` : ""}\n${progressBar(g.score2, g.target)}`
    : "";

  const batBadge = g.bat_move !== null ? "🔒 LOCKED" : "⏳ PICKING";
  const bowlBadge = g.bowl_move !== null ? "🔒 LOCKED" : "⏳ PICKING";

  return [
    `${header}`,
    `<code>${innLabel} | ${score} runs (${ballsStr})</code>${chaseBlock}`,
    ``,
    `📽️ <b>Recent:</b> <code>${strip}</code>`,
    g.last_event ? `<blockquote>${g.last_event}</blockquote>` : "",
    `🏏 <b>${esc(g.batter_name)}</b> (Bat) — ${batBadge}`,
    `⚾ <b>${esc(g.bowler_name)}</b> (Bowl) — ${bowlBadge}`,
    ``,
    `👇 <i>Both players tap a secret number (1–6):</i>`
  ].filter(Boolean).join("\n");
}

export async function startHC(env, msg, maxBalls) {
  const chatId = String(msg.chat.id);
  const userId = String(msg.from.id);
  const name = msg.from.first_name || "Player";

  const existing = await env.DB.prepare("SELECT * FROM hc_games WHERE chat_id = ?").bind(chatId).first();
  if (existing && existing.updated_at > Date.now() - 5 * 60 * 1000) {
    return tg(env, "sendMessage", {
      chat_id: chatId, reply_to_message_id: msg.message_id,
      text: "⚠️ A Hand Cricket match is already live in this GC! Finish it or use /endhc."
    });
  }

  const replyUser = msg.reply_to_message?.from;
  const isTargeted = replyUser && !replyUser.is_bot && String(replyUser.id) !== userId;
  const targetId = isTargeted ? String(replyUser.id) : null;
  const matchId = randId();

  await env.DB.prepare(`
    INSERT OR REPLACE INTO hc_games (chat_id, match_id, status, max_balls, p1_id, p1_name, target_id, ball_log, updated_at)
    VALUES (?, ?, 'waiting', ?, ?, ?, ?, '', ?)
  `).bind(chatId, matchId, maxBalls, userId, name, targetId, Date.now()).run();

  const title = maxBalls ? "⚡ <b>SUPER OVER CHALLENGE (6 Balls)</b>" : "🏏 <b>1v1 HAND CRICKET CHALLENGE</b>";
  const vs = isTargeted
    ? `<b>${esc(name)}</b> ⚔️ <b>${esc(replyUser.first_name)}</b>`
    : `<b>${esc(name)}</b> vs <i>Anyone in GC</i>`;

  return tg(env, "sendMessage", {
    chat_id: chatId, parse_mode: "HTML",
    text: `${title}\n<blockquote>${vs}</blockquote>\nTap below to step onto the pitch!`,
    reply_markup: { inline_keyboard: [[{ text: "🤝 Accept Challenge", callback_data: `hc_acc:${matchId}` }]] }
  });
}

export async function endHC(env, msg) {
  const chatId = String(msg.chat.id);
  const userId = String(msg.from.id);
  const existing = await env.DB.prepare("SELECT * FROM hc_games WHERE chat_id = ?").bind(chatId).first();
  if (!existing) return tg(env, "sendMessage", { chat_id: chatId, text: "No active Hand Cricket match right now." });

  const isPlayer = existing.p1_id === userId || existing.p2_id === userId;
  const isStale = Date.now() - existing.updated_at > 2 * 60 * 1000;
  if (!isPlayer && !isStale) {
    return tg(env, "sendMessage", { chat_id: chatId, text: "⏳ Only current players can end an active match (or wait 2 mins)." });
  }
  await env.DB.prepare("DELETE FROM hc_games WHERE chat_id = ?").bind(chatId).run();
  return tg(env, "sendMessage", { chat_id: chatId, text: "🛑 Match called off! Start a new one with /hc or /superover." });
}

export async function handleHCCallback(env, cb, toast) {
  const data = cb.data || "";
  const chatId = String(cb.message.chat.id);
  const msgId = cb.message.message_id;
  const userId = String(cb.from.id);
  const name = cb.from.first_name || "Player";

  if (data.startsWith("hc_acc:")) {
    const matchId = data.split(":")[1];
    const g = await env.DB.prepare("SELECT * FROM hc_games WHERE chat_id = ? AND match_id = ?").bind(chatId, matchId).first();
    if (!g || g.status !== "waiting") return toast("This challenge is no longer open!", true);
    if (g.p1_id === userId) return toast("You can't play yourself! Wait for a GC member.", true);
    if (g.target_id && g.target_id !== userId) return toast("This challenge is for someone else!", true);

    const tossWinner = Math.random() < 0.5 ? g.p1_id : userId;
    const tossWinnerName = tossWinner === g.p1_id ? g.p1_name : name;
    const upd = await env.DB.prepare(`
      UPDATE hc_games SET p2_id = ?, p2_name = ?, status = 'toss', toss_winner = ?, updated_at = ?
      WHERE chat_id = ? AND match_id = ? AND status = 'waiting'
    `).bind(userId, name, tossWinner, Date.now(), chatId, matchId).run();
    if (!upd.meta || upd.meta.changes !== 1) return toast("Someone else just accepted!");

    await toast("Coin tossed!");
    return tg(env, "editMessageText", {
      chat_id: chatId, message_id: msgId, parse_mode: "HTML",
      text: `🪙 <b>TOSS TIME</b>\n<blockquote><b>${esc(g.p1_name)}</b> ⚔️ <b>${esc(name)}</b></blockquote>\n🎉 <b>${esc(tossWinnerName)}</b> won the toss! Pick your side:`,
      reply_markup: { inline_keyboard: [[
        { text: "🏏 Bat First", callback_data: `hc_toss:${matchId}:bat` },
        { text: "⚾ Bowl First", callback_data: `hc_toss:${matchId}:bowl` }
      ]] }
    });
  }

  if (data.startsWith("hc_toss:")) {
    const [, matchId, choice] = data.split(":");
    const g = await env.DB.prepare("SELECT * FROM hc_games WHERE chat_id = ? AND match_id = ?").bind(chatId, matchId).first();
    if (!g || g.status !== "toss") return toast("Toss already decided!");
    if (g.toss_winner !== userId) return toast("Only the toss winner can choose!", true);

    const p1Bats = (g.toss_winner === g.p1_id && choice === "bat") || (g.toss_winner === g.p2_id && choice === "bowl");
    const batterId = p1Bats ? g.p1_id : g.p2_id;
    const batterName = p1Bats ? g.p1_name : g.p2_name;
    const bowlerId = p1Bats ? g.p2_id : g.p1_id;
    const bowlerName = p1Bats ? g.p2_name : g.p1_name;
    const lastEvent = `🪙 <b>${esc(name)}</b> won the toss and chose to <b>${choice === "bat" ? "Bat" : "Bowl"}</b> first!`;

    const upd = await env.DB.prepare(`
      UPDATE hc_games SET status = 'playing', batter_id = ?, batter_name = ?, bowler_id = ?, bowler_name = ?,
        innings = 1, score1 = 0, score2 = 0, balls = 0, target = 0, bat_move = NULL, bowl_move = NULL,
        resolving = 0, ball_log = '', last_event = ?, updated_at = ?
      WHERE chat_id = ? AND match_id = ? AND status = 'toss'
    `).bind(batterId, batterName, bowlerId, bowlerName, lastEvent, Date.now(), chatId, matchId).run();
    if (!upd.meta || upd.meta.changes !== 1) return toast("Match already underway!");

    const updated = await env.DB.prepare("SELECT * FROM hc_games WHERE chat_id = ?").bind(chatId).first();
    await toast("Play ball!");
    return tg(env, "editMessageText", {
      chat_id: chatId, message_id: msgId, parse_mode: "HTML",
      text: hcBoardText(updated), reply_markup: hcKeyboard(matchId)
    });
  }

  if (data.startsWith("hc_forfeit:")) {
    const matchId = data.split(":")[1];
    const g = await env.DB.prepare("SELECT * FROM hc_games WHERE chat_id = ? AND match_id = ?").bind(chatId, matchId).first();
    if (!g) return toast("Match already ended!");
    if (userId !== g.p1_id && userId !== g.p2_id) return toast("You're not in this match!", true);

    const del = await env.DB.prepare("DELETE FROM hc_games WHERE chat_id = ? AND match_id = ?").bind(chatId, matchId).run();
    if (!del.meta || del.meta.changes !== 1) return toast("Already ended!");

    const winnerId = userId === g.p1_id ? g.p2_id : g.p1_id;
    const winnerName = userId === g.p1_id ? g.p2_name : g.p1_name;
    await addStats(env, chatId, winnerId, winnerName, { points: 30, wins: 1 });
    await toast("You forfeited.");
    return tg(env, "editMessageText", {
      chat_id: chatId, message_id: msgId, parse_mode: "HTML",
      text: `🏳️ <b>${esc(name)}</b> forfeited!\n🏆 <b>${esc(winnerName)}</b> wins by walkover (+30 pts)!`
    });
  }

  if (data.startsWith("hc_play:")) {
    const [, matchId, numStr] = data.split(":");
    const move = parseInt(numStr, 10);
    if (isNaN(move) || move < 1 || move > 6) return toast("Invalid pick.");

    const g = await env.DB.prepare("SELECT * FROM hc_games WHERE chat_id = ? AND match_id = ?").bind(chatId, matchId).first();
    if (!g || g.status !== "playing") return toast("Match already finished!");

    const isBatter = userId === g.batter_id;
    const isBowler = userId === g.bowler_id;
    if (!isBatter && !isBowler) return toast("🚫 You're spectating! Wait for the next match.", true);

    const col = isBatter ? "bat_move" : "bowl_move";
    const r = await env.DB.prepare(
      `UPDATE hc_games SET ${col} = ?, updated_at = ? WHERE chat_id = ? AND match_id = ? AND status = 'playing' AND ${col} IS NULL`
    ).bind(move, Date.now(), chatId, matchId).run();
    if (!r.meta || r.meta.changes !== 1) return toast("🔒 Already locked! Waiting for opponent.");
    await toast(`${isBatter ? "🏏" : "⚾"} Secretly locked ${move}!`);

    const curr = await env.DB.prepare("SELECT * FROM hc_games WHERE chat_id = ? AND match_id = ?").bind(chatId, matchId).first();
    if (!curr) return;

    if (curr.bat_move === null || curr.bowl_move === null) {
      return tg(env, "editMessageText", {
        chat_id: chatId, message_id: msgId, parse_mode: "HTML",
        text: hcBoardText(curr), reply_markup: hcKeyboard(matchId)
      });
    }

    const claim = await env.DB.prepare(
      "UPDATE hc_games SET resolving = 1 WHERE chat_id = ? AND match_id = ? AND resolving = 0 AND bat_move IS NOT NULL AND bowl_move IS NOT NULL"
    ).bind(chatId, matchId).run();
    if (!claim.meta || claim.meta.changes !== 1) return;

    const bat = curr.bat_move;
    const bowl = curr.bowl_move;
    let balls = curr.balls + 1;
    let score1 = curr.score1, score2 = curr.score2, innings = curr.innings, target = curr.target;
    let batterId = curr.batter_id, batterName = curr.batter_name;
    let bowlerId = curr.bowler_id, bowlerName = curr.bowler_name;
    let logArr = (curr.ball_log || "").split(",").filter(Boolean);
    let eventText = "", matchOver = false;

    const isOut = bat === bowl;
    if (isOut) {
      logArr.push("W");
      eventText = `🏏 ${bat} ⚔️ ⚾ ${bowl} ➔ 💥 <b>OUT!</b> ${esc(bowlerName)} strikes!`;
    } else {
      logArr.push(String(bat));
      if (innings === 1) score1 += bat;
      else score2 += bat;
      const lines = COMMENTARY[bat];
      eventText = `🏏 ${bat} ⚔️ ⚾ ${bowl} ➔ <b>+${bat}</b> • ${lines[Math.floor(Math.random() * lines.length)]}`;
    }

    const ballsDone = curr.max_balls > 0 && balls >= curr.max_balls;
    if (innings === 1) {
      if (isOut || ballsDone) {
        innings = 2; target = score1 + 1; balls = 0; logArr = [];
        [batterId, bowlerId] = [bowlerId, batterId];
        [batterName, bowlerName] = [bowlerName, batterName];
        eventText += `\n🔁 <b>INNINGS BREAK!</b> ${esc(batterName)} needs <b>${target}</b> to win!`;
      }
    } else if (score2 >= target || isOut || ballsDone) {
      matchOver = true;
    }

    if (matchOver) {
      await env.DB.prepare("DELETE FROM hc_games WHERE chat_id = ? AND match_id = ?").bind(chatId, matchId).run();
      let banner = "";
      if (score2 > score1) {
        banner = `🏆 <b>${esc(curr.batter_name)} WINS!</b> (+50 pts)`;
        await addStats(env, chatId, curr.batter_id, curr.batter_name, { points: 50, wins: 1, runs: score2 });
        await addStats(env, chatId, curr.bowler_id, curr.bowler_name, { points: 15, runs: score1 });
      } else if (score1 > score2) {
        const m = score1 - score2;
        banner = `🏆 <b>${esc(curr.bowler_name)} WINS</b> by ${m} run${m === 1 ? "" : "s"}! (+50 pts)`;
        await addStats(env, chatId, curr.bowler_id, curr.bowler_name, { points: 50, wins: 1, runs: score1 });
        await addStats(env, chatId, curr.batter_id, curr.batter_name, { points: 15, runs: score2 });
      } else {
        banner = `🤝 <b>IT'S A TIE!</b> Both get +30 pts!`;
        await addStats(env, chatId, curr.bowler_id, curr.bowler_name, { points: 30, runs: score1 });
        await addStats(env, chatId, curr.batter_id, curr.batter_name, { points: 30, runs: score2 });
      }
      return tg(env, "editMessageText", {
        chat_id: chatId, message_id: msgId, parse_mode: "HTML",
        text: `🏁 <b>FULL TIME SCORECARD</b>\n<blockquote>${eventText}</blockquote>\n🏏 ${esc(curr.bowler_name)}: <b>${score1}</b>\n🏏 ${esc(curr.batter_name)}: <b>${score2}</b>\n\n${banner}\n\nPlay again: /hc • /superover • /top`
      });
    }

    const ballLogStr = logArr.slice(-12).join(",");
    await env.DB.prepare(`
      UPDATE hc_games SET innings = ?, score1 = ?, score2 = ?, balls = ?, target = ?,
        batter_id = ?, batter_name = ?, bowler_id = ?, bowler_name = ?,
        bat_move = NULL, bowl_move = NULL, resolving = 0, ball_log = ?, last_event = ?, updated_at = ?
      WHERE chat_id = ? AND match_id = ?
    `).bind(innings, score1, score2, balls, target, batterId, batterName, bowlerId, bowlerName, ballLogStr, eventText, Date.now(), chatId, matchId).run();

    return tg(env, "editMessageText", {
      chat_id: chatId, message_id: msgId, parse_mode: "HTML",
      text: hcBoardText({ ...curr, innings, score1, score2, balls, target, batter_id: batterId, batter_name: batterName, bowler_id: bowlerId, bowler_name: bowlerName, bat_move: null, bowl_move: null, ball_log: ballLogStr, last_event: eventText }),
      reply_markup: hcKeyboard(matchId)
    });
  }
                                                  }
    
