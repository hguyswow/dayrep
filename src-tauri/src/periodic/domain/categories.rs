pub const GAPJI_CATEGORIES: [(i64, &str); 9] = [
    (1, "1.안전.보건관리자 임금등"),
    (2, "2. 안전시설비 등"),
    (3, "3. 개인보호구 및 안전장구 구입비 등"),
    (4, "4. 안전진단비 등"),
    (5, "5. 안전보건교육 및 행사비"),
    (6, "6. 근로자 건강장해 예방비 등"),
    (7, "7. 건설재해예방 기술지도비"),
    (8, "8. 본사사용비"),
    (9, "9.위험성 평가 등에 따른 소요비용"),
];

pub const EULJI_CATEGORIES: [(i64, &str); 9] = [
    (1, "1. 안전관리자등 인건비 및 각종업무수당 등"),
    (2, "2. 안전시설비 등"),
    (3, "3. 개인보호구 및 안전장구 구입비 등"),
    (4, "4. 안전진단비 등"),
    (5, "5. 안전보건 교육비 및 행사비 등"),
    (6, "6. 근로자 건강진단비 등"),
    (7, "7. 건설재해예방기술지도비"),
    (8, "8. 본사 사용비"),
    (9, "9. 위험성 평가 등에 따른 소요비용"),
];

pub fn gapji_name(cat_id: i64) -> String {
    for (id, name) in GAPJI_CATEGORIES {
        if id == cat_id {
            return name.to_string();
        }
    }
    format!("{}. 항목", cat_id)
}

pub fn eulji_name(cat_id: i64) -> String {
    for (id, name) in EULJI_CATEGORIES {
        if id == cat_id {
            return name.to_string();
        }
    }
    format!("{}. 항목", cat_id)
}

pub fn calc_category_name(cat_id: i64) -> String {
    for (id, name) in GAPJI_CATEGORIES {
        if id == cat_id {
            return name.to_string();
        }
    }
    format!("항목 {}", cat_id)
}
