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
    const results = await Promise.all(
      req.body.events.map(handleEvent)
    );
    res.json(results);
  } catch (err) {
    console.error("Webhook error:", err);
    res.status(500).end();
  }
});

// 處理每一個 event
async function handleEvent(event) {
  if (
    event.type !== "message" ||
    event.message.type !== "text"
  ) {
    return Promise.resolve(null);
  }

  const text = event.message.text.trim();

  if (text !== "看學習報告") {
    // 其它訊息先回個簡單提示
    return client.replyMessage(event.replyToken, {
      type: "text",
      text: "輸入「看學習報告」，我會幫你分析最近的弱點喔！",
    });
  }

  const lineUserId = event.source.userId;

  // 1️⃣ 用 line_user_id 找 student_id
  const { data: student, error: studentError } = await supabase
    .from("students")
    .select("id")
    .eq("line_user_id", lineUserId)
    .single();

  if (studentError || !student) {
    console.error("找不到學生資料:", studentError);
    return client.replyMessage(event.replyToken, {
      type: "text",
      text: "找不到你的學生資料，請先跟老師完成學生帳號綁定。",
    });
  }

  const studentId = student.id;

  // 2️⃣ 呼叫 Vercel 上的弱點分析 API
  const weakRes = await fetch(
    `${BASE_URL}/api/student/${studentId}/weak-points`,
    { cache: "no-store" }
  );
  const weak = await weakRes.json();

  // 3️⃣ 呼叫產圖 API（折線 + 雷達）
  const chartsRes = await fetch(
    `${BASE_URL}/api/student/${studentId}/weak-points-charts`,
    { cache: "no-store" }
  );
  const charts = await chartsRes.json();

  const flex = buildWeakReportFlex(weak, charts);

  return client.replyMessage(event.replyToken, flex);
}

// ---- 建立 Flex Message 的函式 ----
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