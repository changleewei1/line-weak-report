// index.js
const express = require("express");
const line = require("@line/bot-sdk");
const { createClient } = require("@supabase/supabase-js");

// ---- 環境變數設定（會在 Render 上設定） ----
const config = {
  channelAccessToken: process.env.LINE_CHANNEL_ACCESS_TOKEN,
  channelSecret: process.env.LINE_CHANNEL_SECRET,
};

const BASE_URL = process.env.BASE_URL || "https://prelearn-app.vercel.app";
const SUPABASE_URL = process.env.SUPABASE_URL;
const SUPABASE_SERVICE_ROLE_KEY = process.env.SUPABASE_SERVICE_ROLE_KEY;

const supabase = createClient(SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY);
const client = new line.Client(config);
const app = express();

// LINE 官方規定：要用 middleware 解析 body
app.post("/callback", line.middleware(config), async (req, res) => {
  try {
    const results = await Promise.all(req.body.events.map(handleEvent));
    res.json(results);
  } catch (err) {
    console.error("Webhook error:", err);
    res.status(500).end();
  }
});

/**
 * 主 event 處理函式
 */
async function handleEvent(event) {
  // ① 處理 postback（按 Flex 按鈕）
  if (event.type === "postback") {
    const data = event.postback.data || "";

    // 綁定學生帳號
    if (data.startsWith("bind_student=")) {
      const lineUserId = data.replace("bind_student=", "");

      try {
        // 先看看有沒有這個學生
        const { data: exists, error: selectError } = await supabase
          .from("students")
          .select("id")
          .eq("line_user_id", lineUserId);

        if (selectError) {
          console.error("檢查學生是否存在時出錯:", selectError);
        }

        if (!exists || exists.length === 0) {
          // 沒有就新增一筆 （只寫 line_user_id，其他欄位你之後再補）
          const { error: insertError } = await supabase
            .from("students")
            .insert({ line_user_id: lineUserId });

          if (insertError) {
            console.error("插入學生資料失敗:", insertError);
            return client.replyMessage(event.replyToken, {
              type: "text",
              text: "綁定失敗，請稍後再試或聯絡老師。",
            });
          }
        }

        // 綁定成功
        return client.replyMessage(event.replyToken, {
          type: "text",
          text: "✅ 綁定成功！現在可以輸入「看學習報告」查看你的學習分析。",
        });
      } catch (e) {
        console.error("綁定學生帳號時發生例外:", e);
        return client.replyMessage(event.replyToken, {
          type: "text",
          text: "綁定時發生錯誤，請稍後再試。",
        });
      }
    }

    // 目前沒有其它 postback，就忽略
    return Promise.resolve(null);
  }

  // ② 處理文字訊息
  if (event.type !== "message" || event.message.type !== "text") {
    return Promise.resolve(null);
  }

  const text = event.message.text.trim();
  const lineUserId = event.source.userId;

  // 先檢查這個 user 是否已綁定學生帳號
  const { data: student, error: studentError } = await supabase
    .from("students")
    .select("id")
    .eq("line_user_id", lineUserId)
    .single();

  // 沒有綁定 → 回傳「綁定用的 Flex」
  if (!student) {
    if (studentError) {
      console.error("找學生資料出錯:", studentError);
    }
    const bindFlex = buildBindFlex(lineUserId);
    return client.replyMessage(event.replyToken, bindFlex);
  }

  // 已經綁定 → 處理指令
  if (text === "看學習報告") {
    return replyWeakReport(event, student.id);
  }

  // 其他文字先回提示
  return client.replyMessage(event.replyToken, {
    type: "text",
    text: "輸入「看學習報告」，我會幫你分析最近的弱點喔！",
  });
}

/**
 * 回覆弱點分析報告（呼叫 Vercel API + 圖表 API）
 */
async function replyWeakReport(event, studentId) {
  try {
    // 1️⃣ 呼叫 Vercel 上的弱點分析 API
    const weakRes = await fetch(
      `${BASE_URL}/api/student/${studentId}/weak-points`,
      { cache: "no-store" }
    );
    const weak = await weakRes.json();

    // 2️⃣ 呼叫產圖 API（折線 + 雷達）
    const chartsRes = await fetch(
      `${BASE_URL}/api/student/${studentId}/weak-points-charts`,
      { cache: "no-store" }
    );
    const charts = await chartsRes.json();

    const flex = buildWeakReportFlex(weak, charts);
    return client.replyMessage(event.replyToken, flex);
  } catch (e) {
    console.error("回覆弱點分析時出錯:", e);
    return client.replyMessage(event.replyToken, {
      type: "text",
      text: "取得學習報告時發生錯誤，請稍後再試。",
    });
  }
}

/**
 * 建立「綁定學生帳號」的 Flex
 */
function buildBindFlex(lineUserId) {
  return {
    type: "flex",
    altText: "學生帳號綁定",
    contents: {
      type: "bubble",
      size: "mega",
      body: {
        type: "box",
        layout: "vertical",
        spacing: "lg",
        contents: [
          {
            type: "text",
            text: "📘 綁定學生帳號",
            weight: "bold",
            size: "lg",
          },
          {
            type: "text",
            text: "第一次使用學習報告系統，需要先綁定你的學生帳號。\n請點下面的按鈕完成綁定。",
            wrap: true,
            size: "sm",
          },
          {
            type: "button",
            style: "primary",
            color: "#3b82f6",
            action: {
              type: "postback",
              label: "✅ 立即綁定",
              data: `bind_student=${lineUserId}`,
            },
          },
        ],
      },
    },
  };
}

/**
 * 建立弱點分析報告 Flex
 */
function buildWeakReportFlex(weak, charts) {
  const nodes = (weak.weak_nodes || []).slice(0, 3);
  const skills = (weak.weak_skills || []).slice(0, 3);

  return {
    type: "flex",
    altText: "你的學習弱點分析報告",
    contents: {
      type: "bubble",
      size: "mega",
      header: {
        type: "box",
        layout: "vertical",
        paddingAll: "md",
        backgroundColor: "#334155",
        contents: [
          {
            type: "text",
            text: "📘 學習弱點分析報告",
            color: "#ffffff",
            weight: "bold",
            size: "lg",
          },
          {
            type: "text",
            text: "依照你最近的答題紀錄產生",
            color: "#cbd5e1",
            size: "xs",
            margin: "sm",
          },
        ],
      },
      body: {
        type: "box",
        layout: "vertical",
        spacing: "md",
        contents: [
          {
            type: "text",
            text: "📉 弱點單元（Node）",
            weight: "bold",
            size: "md",
          },
          ...nodes.map((n) => ({
            type: "box",
            layout: "horizontal",
            contents: [
              {
                type: "text",
                text: `${n.node_id} ${n.node_name ?? ""}`,
                flex: 4,
              },
              {
                type: "text",
                text: `${n.correct_rate}%`,
                flex: 1,
                align: "end",
              },
            ],
          })),
          {
            type: "separator",
            margin: "md",
          },
          {
            type: "text",
            text: "🔍 弱點技能（Skill）",
            weight: "bold",
            size: "md",
          },
          ...skills.map((s) => ({
            type: "box",
            layout: "horizontal",
            contents: [
              {
                type: "text",
                text: s.skill_tag,
                flex: 4,
              },
              {
                type: "text",
                text: `${s.correct_rate}%`,
                flex: 1,
                align: "end",
              },
            ],
          })),
          {
            type: "separator",
            margin: "md",
          },
          {
            type: "text",
            text: "📈 作答趨勢",
            weight: "bold",
            size: "md",
          },
          {
            type: "image",
            url: charts.trend_url,
            size: "full",
            aspectMode: "fit",
          },
          {
            type: "text",
            text: "🎯 各單元正確率雷達圖",
            weight: "bold",
            size: "md",
            margin: "md",
          },
          {
            type: "image",
            url: charts.radar_url,
            size: "full",
            aspectMode: "fit",
          },
        ],
      },
      footer: {
        type: "box",
        layout: "vertical",
        contents: [
          {
            type: "button",
            style: "primary",
            color: "#0f766e",
            action: {
              type: "uri",
              label: "開始補強練習",
              uri: `${BASE_URL}/practice/weak-nodes`, // 之後你可以改成真正的補強頁
            },
          },
        ],
      },
    },
  };
}

// Render 預設會用 PORT 環境變數
const PORT = process.env.PORT || 3000;
app.listen(PORT, () => {
  console.log(`LINE Webhook server running on port ${PORT}`);
});