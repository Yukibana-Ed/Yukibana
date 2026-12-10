import p5 from 'p5';
import { approach, type Point } from './follow.ts';

// A circle that follows the mouse across a canvas the size of the window.
new p5((p: p5) => {
    let ball: Point = { x: 0, y: 0 };

    p.setup = () => {
        p.createCanvas(p.windowWidth, p.windowHeight);
        ball = { x: p.width / 2, y: p.height / 2 };
        console.log(`Canvas: ${p.width} by ${p.height}`);
    };

    p.draw = () => {
        p.background(240);
        ball = approach(ball, { x: p.mouseX, y: p.mouseY }, 0.1);
        p.noStroke();
        p.fill(140, 198, 230);
        p.circle(ball.x, ball.y, 60);
    };

    p.windowResized = () => {
        p.resizeCanvas(p.windowWidth, p.windowHeight);
    };
});
