# FeroHaritalar

Motorla paket dağıtımı için, ara sokaklardan en kısa yolu bulan harita. Telefona uygulama gibi eklenir.

## Kurulum

1. GitHub'da yeni ve herkese açık (Public) bir depo aç, adı `feroharitalar` olsun.
2. Bu klasördeki dosyaların hepsini deponun ana sayfasına yükle. Klasörün kendisini değil, içindekileri.
3. Depoda **Settings > Pages** bölümünde **Deploy from a branch**, `main` ve `/ (root)` seçip kaydet.
4. Birkaç dakika sonra adresin hazır olur: `https://KULLANICIADIN.github.io/feroharitalar/`
5. Telefonda bu adresi aç. iPhone: Safari'de Paylaş > Ana Ekrana Ekle. Android: Chrome menüsü > Ana ekrana ekle.

## Sesli komutlar

- "Adres ekle, Lale Sokak 12" (peş peşe birden fazla adres söylenebilir)
- "Yola çık", "Teslim ettim", "Tekrar", "Dükkana dön", "Bitir", "Hepsini sil"

## Dosyalar

| Dosya | Görevi |
| --- | --- |
| `index.html` | Ekran ve görünüm |
| `uygulama.js` | Konum, ses, duraklar, yolculuk |
| `rota-motoru.js` | Sokakları indirme, en kısa yol algoritması, adres arama |
| `cevrimdisi.js` | 5-30 km çevreyi internetsiz kullanım için indirme |
| `sw.js` | İnternet zayıfken açılma |
| `manifest.json`, `ikon-*.png` | Ana ekrana ekleme |

## Başka programdan adres gönderme

`https://KULLANICIADIN.github.io/feroharitalar/?adres=Lale Sokak 12&adres=Gül Sokak 5`

## Kaynaklar

Harita verisi © OpenStreetMap katkıcıları (ODbL). Harita görüntüsü: OpenFreeMap, OpenMapTiles, MapLibre.
Adres arama: Nominatim, Photon, isteğe bağlı TomTom. Yedek rota: FOSSGIS Valhalla.
