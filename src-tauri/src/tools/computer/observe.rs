use super::{error, Control, Result, Selector};
use serde_json::{json, Value};

pub(super) const DEFAULT_LIMIT: u64 = 20;
pub(super) const MAX_LIMIT: u64 = 50;

#[derive(Clone, Copy)]
pub(super) enum Condition {
    Enabled,
    Visible,
    Hidden,
}

impl Condition {
    pub(super) fn parse(value: Option<&str>) -> Result<Self> {
        match value {
            None | Some("enabled") => Ok(Self::Enabled),
            Some("visible") => Ok(Self::Visible),
            Some("hidden") => Ok(Self::Hidden),
            _ => Err(error(
                "INVALID_INPUT",
                "condition must be enabled, visible, or hidden",
            )),
        }
    }

    pub(super) fn name(self) -> &'static str {
        match self {
            Self::Enabled => "enabled",
            Self::Visible => "visible",
            Self::Hidden => "hidden",
        }
    }
}

fn visible_matches<'a>(
    controls: Vec<Control>,
    selector: Option<&'a Selector>,
) -> impl Iterator<Item = Control> + 'a {
    controls.into_iter().filter(move |c| {
        !c.offscreen && !c.password && selector.is_none_or(|selector| selector.matches(c))
    })
}

pub(super) fn list(
    controls: Vec<Control>,
    truncated: bool,
    selector: Option<&Selector>,
    limit: usize,
) -> Value {
    let mut matches = visible_matches(controls, selector).collect::<Vec<_>>();
    let matched_count = matches.len();
    matches.truncate(limit);
    json!({
        "controls": matches,
        "matched_count": matched_count,
        "has_more": matched_count > limit,
        "scan_truncated": truncated,
    })
}

#[derive(Debug)]
pub(super) enum Observation {
    Pending,
    Matched(Control),
    Hidden,
}

pub(super) fn evaluate(
    controls: Vec<Control>,
    truncated: bool,
    selector: &Selector,
    condition: Condition,
) -> Result<Observation> {
    if truncated {
        return Err(error(
            "UIA_SEARCH_TRUNCATED",
            "UI Automation did not finish inspecting the window. Use computer_list_controls to see partial matches, narrow the application view, or inspect a fresh snapshot.",
        ));
    }
    let mut matches = visible_matches(controls, Some(selector))
        .filter(|c| !matches!(condition, Condition::Enabled) || c.enabled);
    let first = matches.next();
    if matches!(condition, Condition::Hidden) {
        return Ok(if first.is_none() {
            Observation::Hidden
        } else {
            Observation::Pending
        });
    }
    if matches.next().is_some() {
        return Err(error(
            "CONTROL_AMBIGUOUS",
            "More than one control matched. Use computer_list_controls to compare their roles and automation IDs, then refine the selector.",
        ));
    }
    Ok(first.map_or(Observation::Pending, Observation::Matched))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::tools::computer::Bounds;

    fn control(id: &str, enabled: bool) -> Control {
        Control {
            name: "Continue".into(),
            automation_id: id.into(),
            role: "Button".into(),
            enabled,
            offscreen: false,
            password: false,
            focused: false,
            bounds: Bounds {
                x: 0,
                y: 0,
                width: 20,
                height: 20,
            },
            depth: 1,
        }
    }

    fn selector() -> Selector {
        Selector {
            name: Some("Continue".into()),
            ..Selector::default()
        }
    }

    #[test]
    fn lists_visible_candidates_but_not_passwords_and_reports_both_limits() {
        let mut secret = control("secret", true);
        secret.password = true;
        let mut offscreen = control("offscreen", true);
        offscreen.offscreen = true;
        let controls = vec![
            control("enabled", true),
            secret,
            offscreen,
            control("disabled", false),
        ];
        let page = list(controls.clone(), true, Some(&selector()), 1);
        assert_eq!(page["controls"].as_array().unwrap().len(), 1);
        assert_eq!(page["controls"][0]["automation_id"], "enabled");
        assert_eq!(page["matched_count"], 2);
        assert_eq!(page["has_more"], true);
        assert_eq!(page["scan_truncated"], true);
        let all = list(controls, false, None, 50);
        assert_eq!(all["controls"][1]["automation_id"], "disabled");
        assert_eq!(all["controls"][1]["enabled"], false);
        assert_eq!(all["has_more"], false);
        assert_eq!(all["scan_truncated"], false);
        let exact = Selector {
            automation_id: Some("other".into()),
            ..selector()
        };
        assert_eq!(
            list(vec![control("enabled", true)], false, Some(&exact), 1)["matched_count"],
            0
        );
    }

    #[test]
    fn visibility_is_not_readiness_and_only_a_complete_scan_can_prove_absence() {
        let selector = selector();
        let disabled = control("disabled", false);
        let obs = |rows, truncated, condition| evaluate(rows, truncated, &selector, condition);
        assert!(matches!(
            obs(vec![disabled.clone()], false, Condition::Enabled).unwrap(),
            Observation::Pending
        ));
        assert!(
            matches!(obs(vec![disabled.clone()], false, Condition::Visible).unwrap(), Observation::Matched(c) if !c.enabled)
        );
        assert!(matches!(
            obs(vec![disabled.clone()], false, Condition::Hidden).unwrap(),
            Observation::Pending
        ));
        assert!(matches!(
            obs(vec![], false, Condition::Hidden).unwrap(),
            Observation::Hidden
        ));
        let mut offscreen = disabled.clone();
        offscreen.offscreen = true;
        assert!(matches!(
            obs(vec![offscreen], false, Condition::Hidden).unwrap(),
            Observation::Hidden
        ));
        assert_eq!(
            obs(vec![], true, Condition::Hidden).unwrap_err().code(),
            "UIA_SEARCH_TRUNCATED"
        );
        assert_eq!(
            obs(vec![disabled], true, Condition::Visible)
                .unwrap_err()
                .code(),
            "UIA_SEARCH_TRUNCATED"
        );
    }

    #[test]
    fn waits_keep_unique_matches_and_keep_waiting_if_any_match_is_visible() {
        let selector = selector();
        let rows = vec![control("one", true), control("two", true)];
        for condition in [Condition::Enabled, Condition::Visible] {
            assert_eq!(
                evaluate(rows.clone(), false, &selector, condition)
                    .unwrap_err()
                    .code(),
                "CONTROL_AMBIGUOUS"
            );
        }
        assert!(matches!(
            evaluate(rows, false, &selector, Condition::Hidden).unwrap(),
            Observation::Pending
        ));
    }
}
