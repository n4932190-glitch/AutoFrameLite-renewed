import { ImportedImage } from './parser';

/**
 * Generates high quality sample images with distinct color palettes and scenery
 * so testing requires 0 manual file uploads while supporting file uploads fully.
 */
export function generateSampleImages(): ImportedImage[] {
  const samples = [
    {
      id: 'sample-img-1',
      name: 'Sunrise_Mountain.jpg',
      theme: 'sunrise',
      gradient: ['#ff7e5f', '#feb47b', '#d94b49'],
      label: 'Image 1: Golden Mountain Sunrise',
    },
    {
      id: 'sample-img-2',
      name: 'Neon_Cyber_City.jpg',
      theme: 'neon',
      gradient: ['#0f2027', '#203a43', '#2c5364', '#00f2fe'],
      label: 'Image 2: Neon Skyline',
    },
    {
      id: 'sample-img-3',
      name: 'Ocean_Sunset_Coast.jpg',
      theme: 'ocean',
      gradient: ['#2b5876', '#4e4376', '#f3904f'],
      label: 'Image 3: Pacific Sunset',
    },
    {
      id: 'sample-img-4',
      name: 'Emerald_Forest_Path.jpg',
      theme: 'forest',
      gradient: ['#134e5e', '#71b280', '#56ab2f'],
      label: 'Image 4: Emerald Forest Path',
    },
  ];

  return samples.map((sample, idx) => {
    // Render a high-resolution 900x1200 canvas
    const canvas = document.createElement('canvas');
    canvas.width = 900;
    canvas.height = 1200;
    const ctx = canvas.getContext('2d')!;

    // Background gradient
    const grad = ctx.createLinearGradient(0, 0, 900, 1200);
    grad.addColorStop(0, sample.gradient[0]);
    if (sample.gradient.length > 2) {
      grad.addColorStop(0.5, sample.gradient[1]);
      grad.addColorStop(1, sample.gradient[sample.gradient.length - 1]);
    } else {
      grad.addColorStop(1, sample.gradient[1]);
    }
    ctx.fillStyle = grad;
    ctx.fillRect(0, 0, 900, 1200);

    // Decorative landscape shapes
    ctx.fillStyle = 'rgba(255, 255, 255, 0.15)';
    ctx.beginPath();
    ctx.arc(450, 420, 240, 0, Math.PI * 2);
    ctx.fill();

    // Mountain / Wave silhouettes
    ctx.fillStyle = 'rgba(0, 0, 0, 0.28)';
    ctx.beginPath();
    ctx.moveTo(0, 1200);
    ctx.lineTo(0, 750);
    ctx.lineTo(300, 520);
    ctx.lineTo(550, 680);
    ctx.lineTo(750, 480);
    ctx.lineTo(900, 620);
    ctx.lineTo(900, 1200);
    ctx.closePath();
    ctx.fill();

    // Card Badge in center
    ctx.fillStyle = 'rgba(0, 0, 0, 0.45)';
    if (typeof ctx.roundRect === 'function') {
      ctx.roundRect(120, 850, 660, 240, 24);
    } else {
      ctx.fillRect(120, 850, 660, 240);
    }
    ctx.fill();

    ctx.fillStyle = '#ffffff';
    ctx.font = 'bold 54px sans-serif';
    ctx.textAlign = 'center';
    ctx.fillText(`Image ${idx + 1}`, 450, 930);

    ctx.font = '32px sans-serif';
    ctx.fillStyle = 'rgba(255, 255, 255, 0.9)';
    ctx.fillText(sample.name, 450, 990);

    ctx.font = '24px sans-serif';
    ctx.fillStyle = 'rgba(255, 255, 255, 0.7)';
    ctx.fillText('AutoFrame Lite Sample Photo', 450, 1040);

    const dataUrl = canvas.toDataURL('image/jpeg', 0.9);

    return {
      id: sample.id,
      name: sample.name,
      url: dataUrl,
      index: idx + 1,
      width: 900,
      height: 1200,
    };
  });
}
