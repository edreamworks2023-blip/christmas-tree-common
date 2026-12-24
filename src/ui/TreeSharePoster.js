import QRCode from 'qrcode';
import { THEMES } from '../config/themes.js';

function roundRectPath(ctx, x, y, w, h, r) {
  const radius = Math.min(r, w / 2, h / 2);
  ctx.beginPath();
  ctx.moveTo(x + radius, y);
  ctx.arcTo(x + w, y, x + w, y + h, radius);
  ctx.arcTo(x + w, y + h, x, y + h, radius);
  ctx.arcTo(x, y + h, x, y, radius);
  ctx.arcTo(x, y, x + w, y, radius);
  ctx.closePath();
}

function rgbCss(rgb, boost = 1, alpha = 1) {
  const r = Math.min(255, Math.round((rgb?.[0] ?? 0.03) * 255 * boost));
  const g = Math.min(255, Math.round((rgb?.[1] ?? 0.02) * 255 * boost));
  const b = Math.min(255, Math.round((rgb?.[2] ?? 0.04) * 255 * boost));
  return `rgba(${r}, ${g}, ${b}, ${alpha})`;
}

/**
 * 合成 1080×1440 星河圣诞树分享海报（上方展示圣诞树与分享者署名，下方展示微信扫码二维码）。
 */
export async function renderTreeSharePoster({
  treeCanvas,
  greeting = 'Merry Christmas',
  blessing = { to: '', lines: [] },
  sharerName = '',
  themeId = 'classicEmerald',
  photoCount = 0,
  shareUrl,
}) {
  if (!shareUrl) throw new Error('缺少分享链接，无法生成海报二维码');
  if (document.fonts?.ready) {
    await Promise.race([document.fonts.ready, new Promise((r) => setTimeout(r, 2000))]).catch(() => {});
  }

  const theme = THEMES[themeId] || THEMES.classicEmerald;
  const accent = theme.accent || '#f9dda0';
  const textColor = theme.textColor || '#f7e4f0';
  const cleanSharer = String(sharerName || '').trim();
  const cleanGreeting = String(greeting || '').trim() || 'Merry Christmas';

  const W = 1080;
  const H = 1440;
  const canvas = document.createElement('canvas');
  canvas.width = W;
  canvas.height = H;
  const ctx = canvas.getContext('2d', { colorSpace: 'srgb' }) || canvas.getContext('2d');
  if (!ctx) throw new Error('无法创建海报画布');

  // 1. 深空背景与主题光晕
  const bg = ctx.createLinearGradient(0, 0, 0, H);
  bg.addColorStop(0, '#080510');
  bg.addColorStop(0.5, rgbCss(theme.skyGlow, 2.2, 1));
  bg.addColorStop(1, '#05030a');
  ctx.fillStyle = bg;
  ctx.fillRect(0, 0, W, H);

  const aura = ctx.createRadialGradient(W * 0.5, 520, 40, W * 0.5, 520, 560);
  aura.addColorStop(0, theme.accentSoft || 'rgba(249, 221, 160, 0.22)');
  aura.addColorStop(1, 'rgba(8, 5, 14, 0)');
  ctx.fillStyle = aura;
  ctx.fillRect(0, 0, W, H);

  // 轻微星尘点缀
  for (let i = 0; i < 64; i++) {
    const sx = ((Math.sin((i + 1) * 91.37) * 43758.5453) % 1 + 1) % 1;
    const sy = ((Math.sin((i + 1) * 37.19) * 29183.123) % 1 + 1) % 1;
    ctx.fillStyle = i % 3 === 0 ? accent : '#fff6ee';
    ctx.globalAlpha = 0.16 + (i % 5) * 0.09;
    ctx.beginPath();
    ctx.arc(sx * W, sy * H, 1 + (i % 3) * 0.8, 0, Math.PI * 2);
    ctx.fill();
  }
  ctx.globalAlpha = 1;

  // 外层细边框
  ctx.strokeStyle = accent;
  ctx.globalAlpha = 0.42;
  ctx.lineWidth = 2;
  roundRectPath(ctx, 28, 28, W - 56, H - 56, 28);
  ctx.stroke();
  ctx.globalAlpha = 0.18;
  ctx.lineWidth = 1;
  roundRectPath(ctx, 38, 38, W - 76, H - 76, 22);
  ctx.stroke();
  ctx.globalAlpha = 1;

  // 2. 上方圣诞树展示主卡片
  const cardX = 68;
  const cardY = 68;
  const cardW = W - 136;
  const cardH = 960;

  ctx.save();
  roundRectPath(ctx, cardX, cardY, cardW, cardH, 28);
  ctx.clip();
  ctx.fillStyle = '#07050c';
  ctx.fillRect(cardX, cardY, cardW, cardH);

  if (treeCanvas && treeCanvas.width && treeCanvas.height) {
    const scale = Math.max(cardW / treeCanvas.width, cardH / treeCanvas.height);
    const drawW = treeCanvas.width * scale;
    const drawH = treeCanvas.height * scale;
    ctx.drawImage(
      treeCanvas,
      cardX + (cardW - drawW) / 2,
      cardY + (cardH - drawH) / 2,
      drawW,
      drawH
    );
  }

  // 顶部轻柔暗角，保证叠加文字清晰通透
  const topScrim = ctx.createLinearGradient(0, cardY, 0, cardY + 250);
  topScrim.addColorStop(0, 'rgba(6, 4, 12, 0.78)');
  topScrim.addColorStop(1, 'rgba(6, 4, 12, 0)');
  ctx.fillStyle = topScrim;
  ctx.fillRect(cardX, cardY, cardW, 250);
  ctx.restore();

  ctx.strokeStyle = 'rgba(255, 232, 204, 0.28)';
  ctx.lineWidth = 2;
  roundRectPath(ctx, cardX, cardY, cardW, cardH, 28);
  ctx.stroke();

  // 卡片顶部：品牌标识 + 主题祝福语 + 抬头
  ctx.textAlign = 'center';
  ctx.fillStyle = accent;
  ctx.font = '600 21px system-ui, "PingFang SC", "Microsoft YaHei", sans-serif';
  ctx.fillText('✦  GALAXY CHRISTMAS TREE  ✦', W / 2, cardY + 44);

  ctx.save();
  ctx.shadowColor = accent;
  ctx.shadowBlur = 22;
  ctx.fillStyle = textColor;
  ctx.font = 'italic 64px Georgia, "Times New Roman", "PingFang SC", serif';
  ctx.fillText(cleanGreeting, W / 2, cardY + 112, cardW - 96);
  ctx.restore();

  const toText = String(blessing?.to || '').trim();
  if (toText) {
    ctx.save();
    ctx.shadowColor = accent;
    ctx.shadowBlur = 12;
    ctx.fillStyle = 'rgba(255, 246, 238, 0.94)';
    ctx.font = 'italic 40px Georgia, "STKaiti", "KaiTi", serif';
    ctx.fillText(toText, W / 2, cardY + 172, cardW - 120);
    ctx.restore();
  }

  // 3. 底部二维码区（参考图 2 左二维码 + 右说明）
  const qrCanvas = document.createElement('canvas');
  await QRCode.toCanvas(qrCanvas, shareUrl, {
    width: 244,
    margin: 0,
    errorCorrectionLevel: 'M',
    color: {
      dark: '#100c18',
      light: '#ffffff',
    },
  });

  ctx.fillStyle = '#ffffff';
  roundRectPath(ctx, 68, 1072, 284, 284, 20);
  ctx.fill();
  ctx.drawImage(qrCanvas, 88, 1092, 244, 244);

  ctx.textAlign = 'left';
  ctx.fillStyle = accent;
  ctx.font = 'bold 42px system-ui, "PingFang SC", "Microsoft YaHei", sans-serif';
  ctx.fillText('微信扫码', 396, 1152);

  ctx.fillStyle = '#fff6ee';
  ctx.font = '600 32px system-ui, "PingFang SC", "Microsoft YaHei", sans-serif';
  ctx.fillText(
    cleanSharer ? `查收「${cleanSharer}」的圣诞树` : '点亮专属星河圣诞树',
    396,
    1218,
    W - 456
  );

  ctx.fillStyle = 'rgba(246, 232, 218, 0.78)';
  ctx.font = '24px system-ui, "PingFang SC", "Microsoft YaHei", sans-serif';
  ctx.fillText(
    photoCount > 0 ? '旋转赏树 · 星云看照片 · 读冬日祝福' : '旋转赏树 · 赏星河粒子 · 读冬日祝福',
    396,
    1276,
    W - 456
  );

  ctx.fillStyle = 'rgba(246, 232, 218, 0.56)';
  ctx.font = '21px system-ui, "PingFang SC", "Microsoft YaHei", sans-serif';
  ctx.fillText(
    photoCount > 0 ? `${theme.name} · 共 ${photoCount} 张星河照片` : `${theme.name} · 专属星河祝福`,
    396,
    1324,
    W - 456
  );

  return canvas;
}
