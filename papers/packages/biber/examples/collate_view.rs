//! Print `viewSortKey` for each stdin line: `collate_view <locale> <level> <variable> <upper_before_lower>`.
//! Used to check the collator against Perl's Unicode::Collate.
use std::io::BufRead;

fn main() {
    let a: Vec<String> = std::env::args().collect();
    let mut c = biber::collate::Collator::new(&a[1], None);
    c.level = a[2].parse().expect("level");
    c.variable = biber::collate::Variable::parse(&a[3]).expect("variable");
    c.upper_before_lower = a[4] == "1";
    c.normalization = match a.get(5).map(String::as_str) {
        Some("prenormalized") => biber::collate::Normalization::Prenormalized,
        Some("NFD") => biber::collate::Normalization::Nfd,
        _ => biber::collate::Normalization::None,
    };
    for l in std::io::stdin().lock().lines() {
        println!("{}", c.view_sort_key(&l.expect("line")));
    }
}
