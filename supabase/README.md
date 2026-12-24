# Galaxy Christmas Tree · Supabase 分享后端部署清单

本目录提供与旅行书架完全隔离的圣诞树分享后端，默认复用 Supabase 项目 `zpqbbawremufcxxszgde`（如需切换独立项目，只需同步更新 `src/config/supabase.js`）。

## 隔离资源清单

- 数据表：`public.tree_share_capacity`、`public.tree_share_quota`、`public.tree_shares`、`public.tree_share_sessions`、`public.tree_share_objects`、`public.tree_share_object_refs`、`public.tree_share_cleanup`、`public.tree_share_revoked_targets`
- 事务 RPC：`public.tree_share_transaction(p_action text, p_input jsonb)`
- 私有 Storage 桶：`tree-share-photos`（仅允许 `image/jpeg`，单文件上限 300 KiB）
- Edge Function：`tree-share`

## 上线步骤

1. **安装数据库与私有桶**：在 Supabase SQL Editor 执行 [tree-share.sql](./tree-share.sql)。
2. **审计 Storage 策略**：确认 `storage.objects` 中没有允许 `anon`/`authenticated` 通配读写 `tree-share-photos` 的既有策略。
3. **部署 Edge Function**：部署 `supabase/functions/tree-share/`。
4. **关闭旧网关校验**：在 Supabase 控制台将 `tree-share` 的 **Verify JWT with legacy secret** 设为关闭（项目使用 Publishable Key，函数内部按匿名浏览器凭证和 `tree_shares` 权限校验）。
5. **最小线上冒烟验证**：用合成小图验证 `begin -> upload -> finish -> read -> revoke -> clear`，清理测试数据后再构建并推送 GitHub Pages。
