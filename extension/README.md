# SYDV Bütünleşik Köprüsü (Chrome eklentisi)

SYDV uygulamasındaki **"Sistemden Çek"** butonu, hane bilgilerini bu eklenti
aracılığıyla Bütünleşik Sosyal Yardım Bilgi Sistemi'nden alır.

## Nasıl çalışır?

```
SYDV (güncel Chrome)                 SYDV sunucusu                Eklenti (Bütünleşik'in açık olduğu Chrome)
────────────────────                 ─────────────                ──────────────────────────────────────────
"Sistemden Çek" ──► iş oluştur ──►   external_fetch_jobs  ◄── uzun yoklama (≤60 sn)
                                          │                        │
                                          └──── iş ───────────────►│  Bütünleşik oturumuyla AMF sorguları
                                                                   │  (hane, üyeler, merkezi sorgu, gelir, yardımlar)
form doldurulur ◄── sonucu oku ◄──   sonuç kaydı  ◄──────────────  ┘
```

* Sorgu, Bütünleşik sisteme **zaten giriş yapılmış** tarayıcıdan yapılır. HAR dosyası,
  şifre ya da çerez kopyalamaya gerek yoktur.
* Eklenti, Bütünleşik'in Flash uygulamasının gönderdiği isteklerin aynısını
  (`/VO/messagebroker/amf`) tarayıcının kendi oturum çerezleriyle gönderir.
* Sonuçlar SYDV sunucusunda en fazla 30 dakika tutulur, sonra silinir.

## Kurulum (Bütünleşik'in açıldığı Chrome'a)

1. Bu `extension` klasörünü bilgisayara kopyalayın (ör. `C:\SYDV\extension`).
2. Bütünleşik'i açtığınız Chrome'da adres çubuğuna `chrome://extensions` yazın.
3. Sağ üstten **Geliştirici modu**'nu açın.
4. **Paketlenmemiş öğe yükle** → kopyaladığınız `extension` klasörünü seçin.
5. Araç çubuğundaki **S** simgesine tıklayın:
   * **SYDV adresi**: SYDV'yi açtığınız adres (ör. `https://sydv-xxx.vercel.app`)
   * SYDV **kullanıcı adı / şifre** ile **Bağlan**. Şifre saklanmaz; eklentiye özel,
     180 gün geçerli bir anahtar alınır.
6. Bütünleşik sisteme normal şekilde giriş yapın. **Kontrol et** butonu
   "Açık" ve adınızı göstermelidir.
7. Deneme kutusuna bir hane numarası yazıp **Sorgula** ile test edin.

> Eklenti Manifest V2 ile yazıldı. Flash destekli eski Chrome (87) ile uyumludur.
> Güncel Chrome sürümleri Manifest V2 eklentilerini artık çalıştırmaz; eklenti
> Bütünleşik'in açıldığı eski Chrome'a kurulmalıdır.

## Simge rozeti

| Rozet | Anlamı |
|---|---|
| ✓ (yeşil) | Hazır: SYDV'ye bağlı, Bütünleşik oturumu açık |
| ! (turuncu) | Bütünleşik oturumu kapalı ya da süresi dolmuş: Bütünleşik'e giriş yapın |
| × (kırmızı) | SYDV bağlantısı yok ya da yeniden giriş gerekli |
| … (mavi) | Bağlanıyor |

## Kullanım

SYDV'de hane ekleme/düzenleme formunda **Dosya No** alanına Bütünleşik
**hane numarasını** yazıp **SİSTEMDEN ÇEK**'e basın. Eklentinin bulunduğu Chrome
açık olduğu sürece form birkaç saniye içinde dolar. Eklenti çevrimiçi değilse
SYDV bunu hemen bildirir.

## Sorun giderme

* **"Bütünleşik eklentisi çevrimiçi değil"**: Eklentinin kurulu olduğu Chrome
  kapalı ya da eklentide SYDV'ye bağlanılmamış. Rozeti kontrol edin.
* **"Bütünleşik sistemde oturum açık değil"**: Bütünleşik'e yeniden giriş yapın.
  Girişten sonra eklenti durumu birkaç saniye içinde kendiliğinden yenilenir
  (v1.0.5). Bütünleşik sekmesi açıkken sorgular her zaman sekme üzerinden yapılır;
  tanılamadaki "[arka plan] oturum HATASI" satırı bu durumda yalnızca bilgi içindir.
* **"Yeniden giriş gerekli"**: Eklenti anahtarının süresi dolmuş ya da sunucunun
  `SECRET_KEY` değeri değişmiş. Eklentiden tekrar bağlanın.
* **"Vercel güvenlik duvarı isteği engelledi"**: İstek SYDV'ye ulaşmadan Vercel'de
  durduruldu. Eklenti kendiliğinden yeniden dener. Sık oluyorsa Vercel → Firewall'da
  `/api/agent`, `/api/auth/login` ve `/api/external/agent-token` için **Bypass**
  kuralı ekleyin (Pro planda: **System Bypass Rules**'a bilgisayarın IP'sini ekleyin).
  **Tanılama raporu**'ndaki `[SYDV]` satırı bağlantıyı ayrıca sınar.
* Ayrıntılı hata kaydı: `chrome://extensions` → eklenti → **arka plan sayfası** → Console.
