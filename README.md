# Chorus Lab

合唱練習向けのローカル保存型Webアプリです。GitHub Pagesで公開でき、ビルド工程やバックエンドは不要です。

## 機能

- MP3 / WAV / M4Aなどの音源追加、再生、一時停止、シーク、再生速度変更
- 曲ごとの歌詞保存
- 歌詞の各行に再生時刻を付ける同期表示
- 楽譜・資料写真（JPG / PNG / WebP）の保存、拡大表示
- 写真に写った歌詞や印刷文字のOCR（日本語・英語）
- タイムスタンプとメモ
- A-B区間の保存、区間リピート
- 音源・画像を含むJSONバックアップと復元
- PWA manifestとService Workerによるアプリシェルのオフラインキャッシュ

## ローカル保存とプライバシー

音源、歌詞、楽譜画像、目印、練習区間はブラウザのIndexedDBに保存します。ログインやアプリ用サーバーはありません。音源・画像・歌詞をアプリのサーバーへアップロードする処理もありません。

OCRを初めて実行するときは、Tesseract.jsと日本語・英語の認識データをCDNから取得します。OCRはブラウザ内で実行し、画像ファイル自体はOCRサービスへアップロードしません。そのため、OCRエンジンの初回取得にはインターネット接続が必要です。

ブラウザのサイトデータを消去するとIndexedDBの内容も失われる場合があります。別端末への移行や保全のため、アプリ内の「バックアップ」から定期的にJSONを書き出してください。バックアップには音源・写真も含まれるため、ファイルサイズが大きくなる場合があります。

## OCRの範囲

現在のOCRは、写真内の歌詞・見出しなどの印刷文字をテキストとして読み取る機能です。五線譜の音符やリズムを認識し、MusicXMLなどの楽譜データに変換するOMR（光学式楽譜認識）には対応していません。楽譜画像は保存・拡大表示して参照できます。

## 公開

1. GitHubリポジトリの **Settings → Pages** を開きます。
2. Build and deployment の Source を **GitHub Actions** に設定します。
3. `main` ブランチへpushすると、GitHub ActionsがGitHub Pagesへデプロイします。
4. 公開URLはリポジトリの Settings → Pages またはActionsのDeploy jobから確認できます。

## 技術構成

- HTML / CSS / JavaScript ES Modules（ビルド不要）
- HTMLAudioElement
- IndexedDB
- Tesseract.js 7（OCR実行時のみCDNからロード）
- Web App Manifest / Service Worker
