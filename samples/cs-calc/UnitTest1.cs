using Xunit;

namespace CalcTests;

public class CalcAddTests
{
    [Fact]
    public void Add_ReturnsSum() => Assert.Equal(5, Calc.Add(2, 3));

    [Fact]
    public void Add_HandlesNegatives() => Assert.Equal(-1, Calc.Add(2, -3));
}
