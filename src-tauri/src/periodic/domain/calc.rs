use super::categories::calc_category_name;
use serde::{Deserialize, Serialize};
use std::collections::HashMap;

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct GapjiItem {
    pub category: i64,
    pub amount: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct GapjiCategoryRow {
    pub category: i64,
    pub name: String,
    pub prev: i64,
    pub cur: i64,
    pub cum: i64,
    pub ratio: f64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct GapjiTotal {
    pub prev: i64,
    pub cur: i64,
    pub cum: i64,
    pub ratio: f64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct GapjiResult {
    pub site_id: Option<i64>,
    pub safety_budget: i64,
    pub progress_rate: f64,
    pub base_amount: f64,
    pub used: i64,
    pub unused: i64,
    pub categories: Vec<GapjiCategoryRow>,
    pub total: GapjiTotal,
}

pub fn compute_gapji(
    site_id: Option<i64>,
    safety_budget: i64,
    opening: &HashMap<i64, i64>,
    months_before: &[Vec<GapjiItem>],
    current_items: &[GapjiItem],
    progress_rate: f64,
) -> GapjiResult {
    let mut categories_list = Vec::with_capacity(9);
    let mut total_prev: i64 = 0;
    let mut total_cur: i64 = 0;
    let mut total_cum: i64 = 0;

    for cat_id in 1..=9 {
        let mut prev: i64 = *opening.get(&cat_id).unwrap_or(&0);
        for m_items in months_before {
            for it in m_items {
                if it.category == cat_id {
                    prev = prev.saturating_add(it.amount);
                }
            }
        }

        let mut cur: i64 = 0;
        for it in current_items {
            if it.category == cat_id {
                cur = cur.saturating_add(it.amount);
            }
        }

        let cum = prev.saturating_add(cur);
        let ratio = if safety_budget > 0 {
            (cum as f64) / (safety_budget as f64)
        } else {
            0.0
        };

        total_prev = total_prev.saturating_add(prev);
        total_cur = total_cur.saturating_add(cur);
        total_cum = total_cum.saturating_add(cum);

        categories_list.push(GapjiCategoryRow {
            category: cat_id,
            name: calc_category_name(cat_id),
            prev,
            cur,
            cum,
            ratio,
        });
    }

    let total_ratio = if safety_budget > 0 {
        (total_cum as f64) / (safety_budget as f64)
    } else {
        0.0
    };
    let base_amount = (safety_budget as f64) * progress_rate;
    let used = total_cum;
    let unused = safety_budget.saturating_sub(used);

    GapjiResult {
        site_id,
        safety_budget,
        progress_rate,
        base_amount,
        used,
        unused,
        categories: categories_list,
        total: GapjiTotal {
            prev: total_prev,
            cur: total_cur,
            cum: total_cum,
            ratio: total_ratio,
        },
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn approx_eq(a: f64, b: f64) -> bool {
        (a - b).abs() < 1e-9
    }

    #[test]
    fn test_calc_opening_only() {
        let mut opening = HashMap::new();
        opening.insert(1, 100_000);
        opening.insert(2, 200_000);

        let result = compute_gapji(Some(1), 1_000_000, &opening, &[], &[], 0.5);

        assert_eq!(result.safety_budget, 1_000_000);
        assert!(approx_eq(result.progress_rate, 0.5));
        assert!(approx_eq(result.base_amount, 500_000.0));
        assert_eq!(result.used, 300_000);
        assert_eq!(result.unused, 700_000);

        assert_eq!(result.total.prev, 300_000);
        assert_eq!(result.total.cur, 0);
        assert_eq!(result.total.cum, 300_000);
        assert!(approx_eq(result.total.ratio, 0.3));

        let cat1 = &result.categories[0];
        assert_eq!(cat1.category, 1);
        assert_eq!(cat1.prev, 100_000);
        assert_eq!(cat1.cur, 0);
        assert_eq!(cat1.cum, 100_000);
        assert!(approx_eq(cat1.ratio, 0.1));
    }

    #[test]
    fn test_calc_multi_month_accumulation() {
        let mut opening = HashMap::new();
        opening.insert(1, 500_000);
        opening.insert(2, 300_000);

        let m1 = vec![
            GapjiItem { category: 1, amount: 200_000 },
            GapjiItem { category: 2, amount: 100_000 },
        ];
        let m2 = vec![
            GapjiItem { category: 1, amount: 150_000 },
            GapjiItem { category: 3, amount: 400_000 },
        ];
        let m3 = vec![
            GapjiItem { category: 1, amount: 300_000 },
            GapjiItem { category: 2, amount: 250_000 },
        ];

        let result = compute_gapji(Some(1), 10_000_000, &opening, &[m1, m2], &m3, 0.25);

        let cat1 = &result.categories[0];
        assert_eq!(cat1.prev, 850_000);
        assert_eq!(cat1.cur, 300_000);
        assert_eq!(cat1.cum, 1_150_000);

        let cat2 = &result.categories[1];
        assert_eq!(cat2.prev, 400_000);
        assert_eq!(cat2.cur, 250_000);
        assert_eq!(cat2.cum, 650_000);

        let cat3 = &result.categories[2];
        assert_eq!(cat3.prev, 400_000);
        assert_eq!(cat3.cur, 0);
        assert_eq!(cat3.cum, 400_000);

        let total_cum = 1_150_000 + 650_000 + 400_000;
        assert_eq!(result.used, total_cum);
        assert_eq!(result.unused, 10_000_000 - total_cum);
        assert!(approx_eq(result.base_amount, 2_500_000.0));
    }

    #[test]
    fn test_calc_prior_month_edit_propagation() {
        let mut opening = HashMap::new();
        opening.insert(1, 100_000);

        let m1_a = vec![GapjiItem { category: 1, amount: 200_000 }];
        let cur = vec![GapjiItem { category: 1, amount: 50_000 }];
        let res_a = compute_gapji(Some(1), 5_000_000, &opening, &[m1_a], &cur, 0.1);
        assert_eq!(res_a.categories[0].prev, 300_000);
        assert_eq!(res_a.categories[0].cum, 350_000);

        let m1_b = vec![GapjiItem { category: 1, amount: 500_000 }];
        let res_b = compute_gapji(Some(1), 5_000_000, &opening, &[m1_b], &cur, 0.1);
        assert_eq!(res_b.categories[0].prev, 600_000);
        assert_eq!(res_b.categories[0].cum, 650_000);
    }

    #[test]
    fn test_calc_zero_budget_and_edge_cases() {
        let opening = HashMap::new();
        let current = vec![
            GapjiItem { category: 1, amount: 10_000 },
            GapjiItem { category: 0, amount: 999 },
            GapjiItem { category: 10, amount: 999 },
        ];

        let result = compute_gapji(Some(1), 0, &opening, &[], &current, 0.5);
        assert_eq!(result.safety_budget, 0);
        assert!(approx_eq(result.base_amount, 0.0));
        assert_eq!(result.used, 10_000);
        assert_eq!(result.unused, -10_000);
        assert!(approx_eq(result.total.ratio, 0.0));
        assert!(approx_eq(result.categories[0].ratio, 0.0));
    }

    #[test]
    fn test_calc_october_golden_reference() {
        // PLAN_safetycash_port.md 검증값: 예산 127,175,735 * 공정율 0.1602 = 20,373,552.747, 실사용 29,974,502, 미사용 97,201,233
        let mut opening = HashMap::new();
        opening.insert(1, 20_000_000);
        let cur = vec![GapjiItem { category: 2, amount: 9_974_502 }];
        let res = compute_gapji(Some(1), 127_175_735, &opening, &[], &cur, 0.1602);
        assert_eq!(res.used, 29_974_502);
        assert_eq!(res.unused, 97_201_233);
        assert!((res.base_amount - (127_175_735.0_f64 * 0.1602_f64)).abs() < 1e-6);
    }
}
