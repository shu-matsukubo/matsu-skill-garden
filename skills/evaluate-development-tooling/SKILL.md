---
name: evaluate-development-tooling
description: 開発ツール・SkillやAI実装を前提としたフレームワーク・開発技術の選定、grepツールの試用・導入・継続、定期自動化の試用・導入・継続・終了を判断するとき、具体的な改善効果、標準機能の発見しやすさ、利用環境の境界、検索性能、実際の運用と認知負担を確認する。
---

## 概要

実際の運用と認知負担から、開発ツールと自動化の価値を比べる。

## 制約

- 現在の依頼とワークスペース固有の要件を優先し、上位指示と権限の制約を守る。
- 外部サービスへの書き込み・送信・公開の実行手順は、対象ワークスペースで扱う。
- 会社側のSkillsを個人環境へ持ち込まない。
- 日本語の出力では[japanese-output-policy](../japanese-output-policy/SKILL.md)を使う。

## フロー

1. ツールの試用・導入・継続を判断するときは[継続採用の方針](references/guidance.md#継続採用の判断)に従う。運用負担と適合を比べるときは[運用負担の方針](references/guidance.md#運用負担)と[適合の方針](references/guidance.md#ツールの適合)に従う。
2. AIによる実装を前提にフレームワークや開発技術を選ぶときは[AI実装を前提とした技術選定の方針](references/ai-implementation.md)に従う。
3. grepツールを選ぶときは[検索ツールの方針](references/guidance.md#grepツールの選択)に従う。
4. GUIとCLIを選ぶときは[操作方法の方針](references/guidance.md#guiとcliの選択)に従う。
5. Skillの導入や再利用を判断するときは[導入範囲の方針](references/guidance.md#skillの導入範囲)に従う。
6. 定期自動化の導入・継続・終了を判断するときは[自動化の価値の方針](references/guidance.md#自動化の価値)と[起動方法の方針](references/guidance.md#起動方法の継続)に従う。
7. 根拠の確認が必要なときは[出典](references/sources.md)を確認する。
