---
name: review-by-risk
description: 変更の検証方法・品質ゲート・安全策や重要なAgent動作・Skill起動の受け入れを設計するとき、実行環境の互換性確認・障害切り分け、更新後の試験やAI事故の分析を行うときに、入力経路と実行権限、具体的な脅威と検出価値から対策・検証強度を判断する。
---

## 概要

失敗の影響と検出価値から、検証強度と役割分担を設計する。

## 制約

- 現在の依頼とワークスペース固有の要件を優先し、上位指示と権限の制約を守る。
- 外部サービスへの書き込み・送信・公開の実行手順は、対象ワークスペースで扱う。
- 日本語の出力では[japanese-output-policy](../japanese-output-policy/SKILL.md)を使う。

## フロー

1. 検証強度を選ぶときは[検証強度の方針](references/guidance.md#検証強度)に従う。安全策を選ぶときは[脅威モデルの方針](references/guidance.md#脅威モデルと対策)に従う。AI機能の安全性を設計するときやAI事故を分析するときは[入力と権限の方針](references/guidance.md#aiの入力と実行権限)に従う。
2. 重要なAgent動作やSkill起動の受け入れを設計するときは[AgentとSkillの受け入れの方針](references/agent-acceptance.md)に従う。
3. 機械・AI・人の判定を分担するときは[判定の分担の方針](references/guidance.md#判定の分担)に従う。
4. レビューと統合の単位、局所検証後の対象を選ぶときは[検証単位の方針](references/guidance.md#検証と統合の単位)に従う。
5. OSSのアップグレードやEOSL対応では[外部依存の調査の方針](references/guidance.md#外部依存の調査)に従う。更新後の試験は[バージョンアップ後の試験の方針](references/guidance.md#バージョンアップ後の試験)に従う。
6. 実行環境の互換性確認や障害切り分けでは[実行環境の互換性の方針](references/runtime-compatibility.md)に従う。
7. 独立レビューを設計するときは[独立レビューの方針](references/guidance.md#独立レビュー)に従う。
8. 品質ゲートと見逃しへの対策を見直すときは[ゲート改善の方針](references/guidance.md#ゲートの改善)に従う。
9. PRのCI確認を設計するときは[PR検証の方針](references/guidance.md#pr検証の設計)に従う。
10. 根拠の確認が必要なときは[出典](references/sources.md)を確認する。
