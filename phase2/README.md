# フェーズ2 検証記録（2026年12月12日 JST）

## フェーズ1のiPad実機結果

iPad Pro 10.5インチ、iPadOS 17.7.11、Safari。初期16 MiBで共有の宣言上限128・256・512 MiBは成功、1024・2048 MiBは `RangeError: Out of memory`。前回は4096 MiBも失敗した。非共有は128〜2048 MiBの5条件すべて成功した。ページとWorkerともに `crossOriginIsolated=false`、`isSecureContext=true`、`SharedArrayBuffer=undefined`、`WebAssembly=object`。Workerの `Atomics=object`。

## 採用方針と差分

既存のq8 Whisper tinyを再利用できる共有512 MiB・CPU 1スレッドを最初に検証する。Transformers.js 3.5.2と、同梱のONNX Runtime Web 1.22.0-dev.20250409-89f8206ba4を固定。上流のビルドで `MAXIMUM_MEMORY` がEmscriptenのリンク設定に渡されることを確認した。今回の試験用資産はソースからの再ビルドを省き、固定ハッシュの配布物を `python phase2/prepare_runtime.py` で再現可能に加工する。WASMの共有メモリimport上限とJSローダーの初期確保・拡張上限を整合させる。初期16 MiBとその他の演算コードはそのまま。

別ページから既存モデルキャッシュを読み取る。キャッシュ未取得時は同じ配信元から取得し、既存のキャッシュには書き込まない。通常ページ、モデル、Service Workerには変更なし。音声ファイルは端末内でデコードし、16 kHz・モノラルに変換して同じ端末のWorkerに渡す。マイクの利用や本文・音声の送信は行わない。

ONNX Runtimeの派生バイナリとローダーはMIT。元の著作権表示と [MITライセンス](../vendor/onnxruntime-LICENSE.txt)、[第三者通知](../vendor/onnxruntime-ThirdPartyNotices.txt) をリポジトリに同梱済み。変更箇所はこの記録とローダー先頭に明記する。Whisperモデルとライブラリの配布条件は既存の [第三者通知](../THIRD-PARTY-NOTICES.txt) のとおり。
[上流のWASMビルド設定](https://github.com/microsoft/onnxruntime/blob/89f8206ba4/cmake/onnxruntime_webassembly.cmake)

## ローカル検証

ChromiumでWASM単独起動成功（16 MiB、約0.50秒）、tiny初期化成功（キャッシュ7/7、約3.58秒）、Open JTalkのダミー「赤です」の文字起こし完了（推論約3.19秒、誤認識「わかんないです」）。試験中のリクエストは同一オリジンへのGETのみで、モデルの再取得なし。別の確認でWASM内に64 MiBを追加確保し、線形メモリが16 MiBから約70.1 MiBに拡張した。これは拡張経路の確認であり、tiny推論時のピークメモリやSafariの実効上限の測定ではない。3秒目標と精度の達成は未確認。512 MiB構成は対象iPadで未検証。

## iPadでの再試験（公開承認後）

1. 通常の音声認識タブを閉じ、Safariで公開先の `phase2/` を開く。既存モデルキャッシュは消さない。
2. 「1. WASM単独起動」→「2. tiny初期化」の順に実行し、それぞれの所要時間、キャッシュ件数、エラーを記録する。
3. 「ファイル」アプリ内の成人またはダミーの短いWAV／M4Aを選び、「文字起こし」。モデルが既に初期化できていれば、Wi-Fiを切っても試験できる。完了後に「Workerを終了」。
4. 共有版が実機で起動できない、または推論時のメモリ拡張で失敗した場合は、非共有・単一スレッドのONNX Runtimeを次候補とする。

## 公開用ダミー音声

[sample-aka.wav](sample-aka.wav) は「赤です」のみをOpen JTalkで生成した合成音声です。
HTS Voice “NIT ATR503 M001” を使用しました。音声データの出典は [Open JTalk](https://open-jtalk.sourceforge.net/) です。Copyright 2003–2012 Nagoya Institute of Technology, Department of Computer Science および Copyright 2003–2008 Tokyo Institute of Technology, Interdisciplinary Graduate School of Science and Engineering。音声モデルは [CC BY 3.0](https://creativecommons.org/licenses/by/3.0/) です。配布するサンプルは合成したWAVで、音声モデルは同梱していません。

## フェーズ2のiPad実機結果

iPad Pro 10.5インチ、iPadOS 17.7.11、Safari。共有512 MiB・CPU 1スレッド・Whisper tinyで、WASM単独起動1995 ms、tiny初期化8531 ms、既存モデルキャッシュ7/7。機内モードON・Wi-Fi OFFで、sample-aka.wavの文字起こし処理が4800 msで完了。メモリ不足エラーは発生しなかった。期待文「赤です」に対して出力は「わかんないです」。同一音声でChromiumも同じ誤認識が発生したため、現段階でiPad固有の精度問題とは分類しない。次はフェーズ3で成人の直接録音を検証する。
