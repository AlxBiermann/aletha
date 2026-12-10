pub fn many(a: u8, b: u8, c: u8, d: u8, e: u8) -> u8 {
    a + b + c + d + e
}

pub fn deep(x: u32) -> u32 {
    if x > 1 {
        for i in 0..x {
            while i > 2 {
                if i > 3 {
                    return i;
                }
            }
        }
    }
    0
}

#[allow(clippy::too_many_lines)]
pub fn long() -> u32 {
    let mut total = 0;
    total += 0;
    total += 1;
    total += 2;
    total += 3;
    total += 4;
    total += 5;
    total += 6;
    total += 7;
    total += 8;
    total += 9;
    total += 10;
    total += 11;
    total += 12;
    total += 13;
    total += 14;
    total += 15;
    total += 16;
    total += 17;
    total += 18;
    total += 19;
    total += 20;
    total += 21;
    total += 22;
    total += 23;
    total += 24;
    total += 25;
    total += 26;
    total += 27;
    total += 28;
    total += 29;
    total += 30;
    total += 31;
    total += 32;
    total += 33;
    total += 34;
    total += 35;
    total += 36;
    total += 37;
    total += 38;
    total += 39;
    total += 40;
    total += 41;
    total += 42;
    total += 43;
    total += 44;
    total += 45;
    total += 46;
    total += 47;
    total += 48;
    total += 49;
    total += 50;
    total += 51;
    total += 52;
    total += 53;
    total += 54;
    total += 55;
    total += 56;
    total += 57;
    total += 58;
    total += 59;
    total += 60;
    total
}

pub fn branchy(x: u32) -> u32 {
    let mut n = 0;
    if x == 1 || x == 101 {
        n += 1;
    }
    if x == 2 || x == 102 {
        n += 2;
    }
    if x == 3 || x == 103 {
        n += 3;
    }
    if x == 4 || x == 104 {
        n += 4;
    }
    if x == 5 || x == 105 {
        n += 5;
    }
    if x == 6 || x == 106 {
        n += 6;
    }
    if x == 7 || x == 107 {
        n += 7;
    }
    if x == 8 || x == 108 {
        n += 8;
    }
    if x == 9 || x == 109 {
        n += 9;
    }
    if x == 10 || x == 110 {
        n += 10;
    }
    if x == 11 || x == 111 {
        n += 11;
    }
    n
}

pub fn unused() {
    let spare = 1;
}

#[allow(clippy::too_many_arguments)]
pub fn more(a: u8, b: u8, c: u8, d: u8, e: u8) -> u8 {
    a + b + c + d + e
}
