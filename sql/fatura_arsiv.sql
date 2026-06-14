-- Ivme — işlenen fatura arşivi (MariaDB / phpMyAdmin)
-- Veritabanı: mayancur_ivme_invoices

CREATE TABLE IF NOT EXISTS fatura_arsiv (
  kullanici_kodu VARCHAR(64) NOT NULL,
  guid VARCHAR(64) NOT NULL,
  e_fatura_id VARCHAR(64) DEFAULT NULL,
  cari_unvan VARCHAR(512) DEFAULT NULL,
  fatura_tipi VARCHAR(128) DEFAULT NULL,
  issue_date_iso VARCHAR(16) DEFAULT NULL,
  sube_adi VARCHAR(256) DEFAULT NULL,
  kalem_sayisi INT NOT NULL DEFAULT 0,
  irsaliye_var TINYINT(1) NOT NULL DEFAULT 0,
  irsaliye_sayisi INT NOT NULL DEFAULT 0,
  irsaliye_durumu VARCHAR(24) NOT NULL DEFAULT 'irsaliyesiz',
  kalemler_json LONGTEXT,
  irsaliyeler_json LONGTEXT,
  siparisler_json LONGTEXT,
  legal_monetary_json LONGTEXT,
  kaynak VARCHAR(64) DEFAULT NULL,
  xml_metin LONGTEXT,
  genis_detay_json LONGTEXT,
  irsaliye_guncelleme_sayisi INT NOT NULL DEFAULT 0,
  irsaliye_guncelleme_zaman VARCHAR(40) DEFAULT NULL,
  mikro_kabul_zaman VARCHAR(40) DEFAULT NULL,
  olusturma_zaman DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  guncelleme_zaman DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (kullanici_kodu, guid),
  KEY idx_fatura_kullanici_guncelleme (kullanici_kodu, guncelleme_zaman DESC),
  KEY idx_fatura_irsaliye_durumu (kullanici_kodu, irsaliye_durumu),
  KEY idx_fatura_efatura (kullanici_kodu, e_fatura_id),
  KEY idx_fatura_kabul (kullanici_kodu, mikro_kabul_zaman)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
